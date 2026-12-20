"""AutoBOM Headless 客户端 SDK（零依赖，仅使用 Python 标准库）。

让第三方 ERP / PLM（含 Odoo PLM）/ MES / CI 脚本无需打开浏览器，即可调用 AutoBOM 的
7.3 万+ 标准化元器件库完成后台 BOM 自动转化。与 AutoBOM v0.30.0+ 的公共 API v1 契约一致
（:meth:`AutoBOMClient.convert_async` 需要 v0.34.0+，:meth:`AutoBOMClient.get_usage` 需要 v0.41.0+，
:meth:`AutoBOMClient.export_usage` 需要 v0.42.0+，换版对比与取舍的那几个方法需要 v2.21.0+，
文件管理与对比的文件 / 导出 / 按批撤销需要 v2.28.0+）。

快速开始::

    from autobom import AutoBOMClient

    client = AutoBOMClient("https://autobom.example.com", api_key="abk_live_xxx")
    result = client.convert(customer_code="ACME", rows=[
        {"refdes": "C1,C2", "manufacturerPN": "GRM188R71C104KAALD", "qty": 2},
    ])
    for row in result["rows"]:
        print(row["rowNo"], row["matched"], row["materialCode"])

    # 行数多或不想在请求里等结果：交给后台异步转化，再等任务完成
    accepted = client.convert_async(customer_code="ACME", rows=rows, idempotency_key="order-2026-0001")
    job = client.wait_for_job(accepted["jobId"])
    export = client.export_bom(job["bomFileId"], fmt="odoo_json")

    # 密钥可以设每日转化额度：用量与额度用 get_usage 查，超限时抛 AutoBOMQuotaExceededError（SDK 不会自动重试）
    usage = client.get_usage(days=7)
    print(usage["todayUsage"]["conversions"], "/", usage["limits"]["dailyConversionQuota"])

    # 用量明细可以导出成 CSV 留档；额度用到提醒阈值时，密钥的主人会在站内与邮件里收到提醒
    csv_text = client.export_usage(days=30)

本模块不依赖任何第三方包，兼容 Python 3.8+。
"""

from __future__ import annotations

import json
import mimetypes
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from typing import Any, Dict, Iterable, Iterator, List, Optional, Tuple, Union

__all__ = [
    "AutoBOMError",
    "AutoBOMAuthError",
    "AutoBOMRateLimitError",
    "AutoBOMQuotaExceededError",
    "AutoBOMDuplicateError",
    "AutoBOMClient",
]

__version__ = "0.1.0"

PollState = Dict[str, Any]


class AutoBOMError(Exception):
    """AutoBOM 返回了非 2xx 响应，或响应体不符合约定。"""

    def __init__(self, message: str, status: int = 0, body: Any = None):
        super().__init__(message)
        self.message = message
        self.status = status
        self.body = body


class AutoBOMAuthError(AutoBOMError):
    """API 密钥无效、已吊销、已过期，或缺少所需作用域 / 权限。"""


class AutoBOMRateLimitError(AutoBOMError):
    """触发了限流；``retry_after`` 为服务端建议的重试等待秒数。"""

    def __init__(self, message: str, status: int, body: Any, retry_after: float = 0.0):
        super().__init__(message, status, body)
        self.retry_after = retry_after


class AutoBOMDuplicateError(AutoBOMError):
    """上传的 Excel 与该客户已导入的某个文件完全相同（SHA-256 一致），服务端没有创建新任务。

    ``bom_file_id`` 指向既有的 BOM，可直接调用 :meth:`AutoBOMClient.export_bom` 取结果；
    ``data`` 保留了服务端的完整返回（含 sha256 与导出地址）。
    """

    def __init__(self, message: str, data: Dict[str, Any]):
        super().__init__(message, 200, data)
        self.data = data
        self.bom_file_id = str(data.get("bomFileId") or "")


class AutoBOMQuotaExceededError(AutoBOMRateLimitError):
    """这把 API 密钥今天的转化额度已用完（响应体里 ``code == "quota_exceeded"``，AutoBOM v0.41.0+）。

    幂等重放与失败的请求不占额度。额度要到下个自然日（``resets_at``）才恢复，等下去没有意义，
    所以 SDK 遇到它不自动重试：要么等 ``resets_at`` 之后再来，要么请管理员在 ``/admin/integrations`` 调整额度。
    ``limit`` / ``used`` 是当天的额度与已受理的转化次数；用量见 :meth:`AutoBOMClient.get_usage`。
    """

    def __init__(self, message: str, status: int, body: Any, retry_after: float, details: Optional[Dict[str, Any]] = None):
        super().__init__(message, status, body, retry_after)
        details = details if isinstance(details, dict) else {}
        self.limit = details.get("limit")
        self.used = details.get("used")
        self.resets_at = details.get("resetsAt")


def _try_json(raw: bytes) -> Any:
    text = raw.decode("utf-8", errors="replace")
    try:
        return json.loads(text) if text else {}
    except ValueError:
        return None


def _quota_details(parsed: Any) -> Optional[Dict[str, Any]]:
    """响应体是不是「每日转化额度已用完」（顶层 ``code == quota_exceeded``）；是的话返回它的 details。"""
    if isinstance(parsed, dict) and parsed.get("code") == "quota_exceeded":
        details = parsed.get("details")
        return details if isinstance(details, dict) else {}
    return None


class AutoBOMClient:
    """AutoBOM 公共 API v1 的同步客户端。

    参数:
        base_url:      AutoBOM 服务地址，例如 ``https://autobom.example.com``（末尾斜杠可有可无）。
        api_key:       在 ``/admin/integrations`` 签发的 API 密钥（``abk_live_...``）。也可通过环境变量
                       ``AUTOBOM_API_KEY`` 提供。
        timeout:       单次 HTTP 请求超时秒数。
        max_retries:   遇到限流（429）时的最大自动重试次数。
        user_agent:    自定义 User-Agent，便于服务端审计识别来源系统。
    """

    def __init__(
        self,
        base_url: str,
        api_key: Optional[str] = None,
        *,
        timeout: float = 30.0,
        max_retries: int = 3,
        user_agent: str = "autobom-python-sdk/" + __version__,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key or os.environ.get("AUTOBOM_API_KEY") or ""
        if not self.api_key:
            raise ValueError("必须提供 api_key，或设置环境变量 AUTOBOM_API_KEY。")
        self.timeout = timeout
        self.max_retries = max_retries
        self.user_agent = user_agent

    # ------------------------------------------------------------------ HTTP 基础

    def _request(
        self,
        method: str,
        path: str,
        *,
        json_body: Optional[Dict[str, Any]] = None,
        data: Optional[bytes] = None,
        headers: Optional[Dict[str, str]] = None,
        allow_statuses: Iterable[int] = (),
        raw: bool = False,
        raw_bytes: bool = False,
        headers_out: Optional[Dict[str, str]] = None,
    ) -> Any:
        """发一次请求并返回响应体。

        ``raw=True`` 时成功响应（2xx）按文本原样返回（用于 CSV 等非 JSON 响应，去掉开头的 BOM）；失败响应仍走统一的错误映射。
        ``raw_bytes=True`` 时成功响应按原始字节返回（用于 Excel 等二进制响应）；``headers_out`` 是调用方给的字典，
        成功时带回响应头里的 Content-Type 与 Content-Disposition（文件名与类型照服务端登记）。
        """
        url = self.base_url + path
        req_headers = {
            "Authorization": "Bearer " + self.api_key,
            "Accept": "application/json",
            "User-Agent": self.user_agent,
        }
        if headers:
            req_headers.update(headers)

        body: Optional[bytes] = None
        if json_body is not None:
            # 与浏览器端 JSON.stringify 的行为一致：值为 None 的可选参数不进请求体。
            # 服务端的校验把「没传」和「传了 null」区别对待（optional 不接受 null），带上 null 会被 422 拒绝
            json_body = {key: value for key, value in json_body.items() if value is not None}
            body = json.dumps(json_body, ensure_ascii=False).encode("utf-8")
            req_headers.setdefault("Content-Type", "application/json")
        elif data is not None:
            body = data

        attempts = 0
        while True:
            attempts += 1
            req = urllib.request.Request(url, data=body, method=method, headers=req_headers)
            try:
                with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                    body = resp.read()
                    if raw and 200 <= resp.status < 300:
                        return body.decode("utf-8-sig", errors="replace")
                    if raw_bytes and 200 <= resp.status < 300:
                        if headers_out is not None:
                            headers_out["Content-Type"] = resp.headers.get("Content-Type") or "application/octet-stream"
                            headers_out["Content-Disposition"] = resp.headers.get("Content-Disposition") or ""
                        return body
                    return self._parse(resp.status, body, allow_statuses)
            except urllib.error.HTTPError as err:
                payload = err.read()
                status = err.code
                # 额度超限也是 429，但要等到下个自然日才恢复：不重试，直接抛出去
                if status == 429 and attempts <= self.max_retries and _quota_details(_try_json(payload)) is None:
                    retry_after = float(err.headers.get("Retry-After") or "1")
                    time.sleep(max(0.5, retry_after))
                    continue
                return self._parse(status, payload, allow_statuses, raise_on_error=True)

    def _parse(self, status: int, raw: bytes, allow_statuses: Iterable[int], raise_on_error: bool = False) -> Any:
        text = raw.decode("utf-8", errors="replace")
        try:
            parsed = json.loads(text) if text else {}
        except ValueError:
            parsed = None

        ok = 200 <= status < 300 or status in allow_statuses
        if ok and not raise_on_error:
            return parsed

        message = ""
        body = parsed
        if isinstance(parsed, dict):
            message = str(parsed.get("message") or parsed.get("error") or "")
        if not message:
            message = (text or "HTTP %s" % status)[:300]

        if status in (401, 403):
            raise AutoBOMAuthError(message or "认证失败。", status, body)
        if status == 429:
            quota_details = _quota_details(parsed)
            if quota_details is not None:
                raise AutoBOMQuotaExceededError(
                    message or "今日转化额度已用完。",
                    status,
                    body,
                    float(quota_details.get("retryAfterSec") or 0),
                    quota_details,
                )
            raise AutoBOMRateLimitError(message or "请求过于频繁。", status, body)
        raise AutoBOMError(message, status, body)

    @staticmethod
    def _data(payload: Any) -> Any:
        """取出统一响应包 ``{"success": true, "data": ...}`` 里的 ``data``。"""
        if isinstance(payload, dict) and "data" in payload:
            return payload["data"]
        return payload

    # ------------------------------------------------------------------ 元信息

    def openapi(self) -> Dict[str, Any]:
        """获取 OpenAPI 3.1.0 规范（无需认证）。"""
        url = self.base_url + "/api/v1/openapi.json"
        req = urllib.request.Request(url, headers={"Accept": "application/json", "User-Agent": self.user_agent})
        with urllib.request.urlopen(req, timeout=self.timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))

    # ------------------------------------------------------------------ BOM 转化

    def convert(
        self,
        *,
        customer_id: Optional[str] = None,
        customer_code: Optional[str] = None,
        rows: List[Dict[str, Any]],
        version_label: Optional[str] = None,
        matching_profile_id: Optional[str] = None,
        top_k: Optional[int] = None,
        persist: bool = False,
        idempotency_key: Optional[str] = None,
    ) -> Dict[str, Any]:
        """结构化 JSON 实时 / 落库转化（``POST /api/v1/convert``）。

        ``persist=False`` 为无状态实时匹配（单次最多 500 行）；``persist=True`` 会落库并生成匹配运行与候选记录，
        必须提供 ``idempotency_key``（不传则自动生成），网络重试不会产生重复数据。
        """
        if not customer_id and not customer_code:
            raise ValueError("必须提供 customer_id 或 customer_code。")
        if not rows:
            raise ValueError("rows 不能为空。")
        headers: Dict[str, str] = {}
        body: Dict[str, Any] = {
            "customerId": customer_id,
            "customerCode": customer_code,
            "versionLabel": version_label,
            "matchingProfileId": matching_profile_id,
            "topK": top_k,
            "persist": persist,
            "rows": rows,
        }
        if persist:
            key = idempotency_key or str(uuid.uuid4())
            headers["Idempotency-Key"] = key
        payload = self._request("POST", "/api/v1/convert", json_body=body, headers=headers)
        return self._data(payload)

    def convert_async(
        self,
        *,
        customer_id: Optional[str] = None,
        customer_code: Optional[str] = None,
        rows: List[Dict[str, Any]],
        version_label: Optional[str] = None,
        matching_profile_id: Optional[str] = None,
        conversion_profile_id: Optional[str] = None,
        export_template_id: Optional[str] = None,
        project_id: Optional[str] = None,
        carry_over_from_bom_id: Optional[str] = None,
        idempotency_key: Optional[str] = None,
    ) -> Dict[str, Any]:
        """把结构化 JSON 行交给后台异步转化（``POST /api/v1/convert/async``，单次最多 10000 行，AutoBOM v0.34.0+）。

        与 :meth:`convert` 的区别：不在请求里等匹配结果，服务端受理后（HTTP 202）由后台跑与 Excel 上传相同的
        流水线（暂存 → 匹配 → 自动导出 → 复核队列）。返回 ``{"jobId", "statusUrl", "rowCount", "invalidRows", ...}``，
        之后调用 :meth:`wait_for_job` 等待完成——返回的任务对象里 ``result`` 是结果摘要、``bomFileId`` 可直接传给
        :meth:`export_bom`。

        幂等：同一客户下同一个 ``idempotency_key``（不论内容是否变化）只受理一次；不带键时按请求内容去重。
        重复请求不抛异常，返回的对象里 ``duplicate`` 为 ``True``，``jobId`` / ``jobStatus`` 指向既有任务
        （网络重试时据此继续轮询即可）。``invalidRows`` 是缺少可匹配字段的行号，这些行不参与匹配。
        """
        if not customer_id and not customer_code:
            raise ValueError("必须提供 customer_id 或 customer_code。")
        if not rows:
            raise ValueError("rows 不能为空。")
        headers: Dict[str, str] = {}
        if idempotency_key:
            headers["Idempotency-Key"] = idempotency_key
        body: Dict[str, Any] = {
            "customerId": customer_id,
            "customerCode": customer_code,
            "versionLabel": version_label,
            "conversionProfileId": conversion_profile_id,
            "matchingProfileId": matching_profile_id,
            "exportTemplateId": export_template_id,
            "projectId": project_id,
            "carryOverFromBomId": carry_over_from_bom_id,
            "rows": rows,
        }
        payload = self._request("POST", "/api/v1/convert/async", json_body=body, headers=headers)
        data = self._data(payload)
        if isinstance(data, dict):
            data["duplicate"] = bool(isinstance(payload, dict) and payload.get("duplicate"))
        return data

    def match_materials(
        self,
        items: List[Dict[str, Any]],
        *,
        customer_id: Optional[str] = None,
        customer_code: Optional[str] = None,
        top_k: Optional[int] = None,
    ) -> Dict[str, Any]:
        """批量元器件标准化推荐（``POST /api/v1/materials/match``，单次最多 100 条）。"""
        payload = self._request(
            "POST",
            "/api/v1/materials/match",
            json_body={"customerId": customer_id, "customerCode": customer_code, "topK": top_k, "items": items},
        )
        return self._data(payload)

    def import_excel(
        self,
        file_path: str,
        *,
        customer_id: Optional[str] = None,
        customer_code: Optional[str] = None,
        version_label: Optional[str] = None,
        arrangement: str = "列",
        match_mode: str = "性能优先",
        extra_fields: Optional[Dict[str, str]] = None,
    ) -> Dict[str, Any]:
        """上传原始 Excel BOM 并异步入队（``POST /api/v1/boms/import``）。

        返回 ``{"jobId", "statusUrl", ...}``。同一文件对同一客户重复上传时服务端不会创建新任务，
        而是抛出 :class:`AutoBOMDuplicateError`（其 ``bom_file_id`` 指向既有 BOM）。
        之后请调用 :meth:`wait_for_job` 等待完成。
        """
        if not customer_id and not customer_code:
            raise ValueError("必须提供 customer_id 或 customer_code。")
        with open(file_path, "rb") as fh:
            content = fh.read()
        filename = os.path.basename(file_path)
        content_type = mimetypes.guess_type(filename)[0] or "application/octet-stream"

        boundary = "----AutoBOMSDK" + uuid.uuid4().hex
        fields: Dict[str, str] = {
            "customerId": customer_id or "",
            "customerCode": customer_code or "",
            "versionLabel": version_label or "",
            "arrangement": arrangement,
            "matchMode": match_mode,
        }
        if extra_fields:
            fields.update(extra_fields)

        parts: List[bytes] = []
        for name, value in fields.items():
            if value is None or value == "":
                continue
            parts.append(
                (
                    "--%s\r\nContent-Disposition: form-data; name=\"%s\"\r\n\r\n%s\r\n"
                    % (boundary, name, value)
                ).encode("utf-8")
            )
        parts.append(
            (
                '--%s\r\nContent-Disposition: form-data; name="file"; filename="%s"\r\n'
                "Content-Type: %s\r\n\r\n" % (boundary, filename, content_type)
            ).encode("utf-8")
        )
        parts.append(content)
        parts.append(("--%s--\r\n" % boundary).encode("utf-8"))
        body = b"".join(parts)

        payload = self._request(
            "POST",
            "/api/v1/boms/import",
            data=body,
            headers={"Content-Type": "multipart/form-data; boundary=" + boundary},
        )
        if isinstance(payload, dict) and payload.get("duplicate"):
            dup_data = payload.get("data") if isinstance(payload.get("data"), dict) else payload
            raise AutoBOMDuplicateError(
                "该文件此前已导入过（内容完全相同），未创建新任务；既有 BOM：%s" % dup_data.get("bomFileId"),
                dup_data,
            )
        return self._data(payload)

    def get_job(self, job_id: str) -> Dict[str, Any]:
        """查询异步任务状态（``GET /api/v1/jobs/{jobId}``）。"""
        return self._data(self._request("GET", "/api/v1/jobs/" + urllib.parse.quote(job_id)))

    def wait_for_job(
        self,
        job_id: str,
        *,
        timeout: float = 600.0,
        poll_interval: float = 2.0,
        terminal_ok: Iterable[str] = ("completed", "succeeded"),
        terminal_fail: Iterable[str] = ("failed", "cancelled", "rolled_back"),
    ) -> Dict[str, Any]:
        """轮询直到任务进入终态。

        成功终态返回完整的任务对象；失败终态抛出 :class:`AutoBOMError`；超时同样抛出 :class:`AutoBOMError`。
        """
        deadline = time.monotonic() + timeout
        ok_set = set(terminal_ok)
        fail_set = set(terminal_fail)
        last: Dict[str, Any] = {}
        while time.monotonic() < deadline:
            last = self.get_job(job_id)
            status = str(last.get("status") or "")
            if status in ok_set:
                return last
            if status in fail_set:
                raise AutoBOMError("任务 %s 进入失败终态：%s" % (job_id, status), 0, last)
            time.sleep(poll_interval)
        raise AutoBOMError("等待任务 %s 超时（%.0f 秒）。" % (job_id, timeout), 0, last)

    # ------------------------------------------------------------------ 用量与额度

    def get_usage(self, days: int = 7) -> Dict[str, Any]:
        """查这把密钥的开放 API 用量（``GET /api/v1/usage``，AutoBOM v0.41.0+）。

        返回 ``{"timeZone", "today", "quotaResetsAt", "days", "limits", "todayUsage", "totals", "history", "endpoints"}``：
        ``limits.dailyConversionQuota`` 是每日转化额度（``None`` 表示不限），``todayUsage.conversions`` 是今天已受理的转化次数
        （幂等重放与失败的请求不计），``quotaResetsAt`` 是额度清零的时刻。``history`` 从旧到新、没记录的日子补 0；
        ``endpoints`` 是统计窗口内各接口的请求数；``todayUsage.rateLimited`` / ``denied`` 是被限流与被拒绝的次数。
        """
        days = int(days)
        if days < 1 or days > 90:
            raise ValueError("days 必须在 1 到 90 之间。")
        return self._data(self._request("GET", "/api/v1/usage?days=%d" % days))

    def export_usage(self, days: int = 7) -> str:
        """把用量导出成 CSV（``GET /api/v1/usage/export``，AutoBOM v0.42.0+）。

        这把密钥逐日的用量，各接口的请求数每个接口一列。返回 CSV 文本（已去掉开头的 BOM，换行是 CRLF）；
        以 ``=`` ``+`` ``-`` ``@`` 开头的文本服务端已补单引号，不会被表格软件当成公式。
        要用 Excel 直接打开：写文件时用 ``utf-8-sig`` 编码，例如 ``open("usage.csv", "w", encoding="utf-8-sig", newline="")``。
        """
        days = int(days)
        if days < 1 or days > 90:
            raise ValueError("days 必须在 1 到 90 之间。")
        return str(self._request("GET", "/api/v1/usage/export?days=%d" % days, raw=True))

    def retry_auto_sync(self, job_id: str, *, connection_ids: Optional[List[str]] = None) -> Dict[str, Any]:
        """重试任务中失败的外部自动联动连接（``POST /api/v1/jobs/{jobId}/retry-auto-sync``）。

        仅重跑上次失败的目标，保留已经成功的连接结果（需要 ``deliveries:write``）。
        """
        body: Dict[str, Any] = {}
        if connection_ids is not None:
            body["connectionIds"] = connection_ids
        return self._data(
            self._request(
                "POST",
                "/api/v1/jobs/%s/retry-auto-sync" % urllib.parse.quote(job_id),
                json_body=body,
            )
        )

    def export_bom(self, bom_file_id: str, *, fmt: str = "json") -> Union[Dict[str, Any], str]:
        """导出标准化结果（``GET /api/v1/boms/{bomFileId}/export``）。

        ``fmt`` 取 ``json`` / ``odoo_json`` 时返回字典；取 ``odoo_csv`` 时返回 CSV 文本（已去掉开头的 BOM）。
        """
        payload = self._request(
            "GET",
            "/api/v1/boms/%s/export?format=%s" % (urllib.parse.quote(bom_file_id), fmt),
            raw=(fmt == "odoo_csv"),
        )
        if fmt == "odoo_csv":
            return str(payload)
        return self._data(payload)

    # ------------------------------------------------------------------ 外部系统集成

    def sync_all(self, bom_file_id: str) -> Dict[str, Any]:
        """一键把 BOM 同步到该客户全部启用的 Odoo / Jira / Confluence 连接（``POST /api/v1/integrations/sync-all``）。

        返回 ``{"total", "succeeded", "failed", "results": [...]}``；单个连接失败不会中断其余连接。
        """
        return self._data(
            self._request("POST", "/api/v1/integrations/sync-all", json_body={"bomFileId": bom_file_id})
        )

    def push_to_odoo(self, connection_id: str, bom_file_id: str) -> Dict[str, Any]:
        """把已转化的 BOM 推送至 Odoo ``mrp.bom``（``POST /api/v1/integrations/odoo/push``）。"""
        return self._data(
            self._request(
                "POST",
                "/api/v1/integrations/odoo/push",
                json_body={"connectionId": connection_id, "bomFileId": bom_file_id},
            )
        )

    def convert_odoo_bom(
        self,
        bom: Dict[str, Any],
        *,
        customer_id: Optional[str] = None,
        customer_code: Optional[str] = None,
        matching_profile_id: Optional[str] = None,
        persist: bool = False,
        idempotency_key: Optional[str] = None,
        connection_id: Optional[str] = None,
        push_back: bool = False,
    ) -> Dict[str, Any]:
        """直接接收 Odoo ``mrp.bom`` JSON 做一步式转化（``POST /api/v1/integrations/odoo/convert-bom``）。

        BOM 放在请求体的 ``bom`` 字段（单次最多 500 行）。``persist=True`` 落库时必须带 ``idempotency_key``
        （不传则自动生成）。
        """
        # 与异步接口同一个口径：服务端对「开了 push_back 却没给 connection_id」回 422（此前会落库回 200，但什么都没有推送）
        if push_back and not connection_id:
            raise ValueError("开启 push_back 时必须提供 connection_id。")
        headers: Dict[str, str] = {}
        if persist:
            headers["Idempotency-Key"] = idempotency_key or str(uuid.uuid4())
        body: Dict[str, Any] = {
            "customerId": customer_id,
            "customerCode": customer_code,
            "matchingProfileId": matching_profile_id,
            "persist": persist,
            "connectionId": connection_id,
            "pushBack": push_back,
            "bom": bom,
        }
        return self._data(self._request("POST", "/api/v1/integrations/odoo/convert-bom", json_body=body, headers=headers))

    def convert_odoo_bom_async(
        self,
        bom: Dict[str, Any],
        *,
        customer_id: Optional[str] = None,
        customer_code: Optional[str] = None,
        matching_profile_id: Optional[str] = None,
        push_back: bool = False,
        connection_id: Optional[str] = None,
        idempotency_key: Optional[str] = None,
    ) -> Dict[str, Any]:
        """把 Odoo ``mrp.bom`` JSON 交给后台异步转化（``POST /api/v1/integrations/odoo/convert-bom/async``，单次最多 10000 行）。

        入参与 :meth:`convert_odoo_bom` 的 ``bom`` 相同，行一定落库（需要 ``boms:write``）。返回
        ``{"jobId", "statusUrl", "rowCount", "invalidRows", ...}``，之后调用 :meth:`wait_for_job` 等待完成，
        再用返回的 ``bomFileId`` 调 :meth:`export_bom`（``fmt="odoo_json"``）——得到的 ``products_to_upsert`` /
        ``bom_line_ids`` / ``summary`` 与 :meth:`convert_odoo_bom` 返回的 ``odooBom`` 同形状，清单行的 ``line_id``
        出现在每行的 ``external_line_id`` 里。传 ``push_back=True`` 且提供 ``connection_id`` 时（另需 ``deliveries:write``），
        转化完成后由后台自动推送到指定 Odoo 连接，进度与结果见任务的 ``autoSync`` 字段。
        重复请求不抛异常，返回的对象里 ``duplicate`` 为 ``True``、``jobId`` 指向既有任务。
        """
        if not customer_id and not customer_code:
            raise ValueError("必须提供 customer_id 或 customer_code。")
        if push_back and not connection_id:
            raise ValueError("开启 push_back 时必须提供 connection_id。")
        headers: Dict[str, str] = {}
        if idempotency_key:
            headers["Idempotency-Key"] = idempotency_key
        body: Dict[str, Any] = {
            "customerId": customer_id,
            "customerCode": customer_code,
            "matchingProfileId": matching_profile_id,
            "bom": bom,
        }
        if push_back:
            body["pushBack"] = True
            body["connectionId"] = connection_id
        payload = self._request("POST", "/api/v1/integrations/odoo/convert-bom/async", json_body=body, headers=headers)
        data = self._data(payload)
        if isinstance(data, dict):
            data["duplicate"] = bool(isinstance(payload, dict) and payload.get("duplicate"))
        return data

    def eco_diff(self, base_bom_id: str, target_bom_id: str) -> Dict[str, Any]:
        """计算两版 BOM 的 Odoo ``mrp.eco`` 变更差异（``POST /api/v1/integrations/odoo/eco-diff``）。"""
        return self._data(
            self._request(
                "POST",
                "/api/v1/integrations/odoo/eco-diff",
                json_body={"baseBomId": base_bom_id, "targetBomId": target_bom_id},
            )
        )

    def create_jira_issue(self, connection_id: str, bom_file_id: str) -> Dict[str, Any]:
        """把 BOM 的未匹配 / 待补库清单建成 Jira 工单（``POST /api/v1/integrations/jira/issues``）。"""
        return self._data(
            self._request(
                "POST",
                "/api/v1/integrations/jira/issues",
                json_body={"connectionId": connection_id, "bomFileId": bom_file_id},
            )
        )

    def publish_to_confluence(
        self,
        connection_id: str,
        bom_file_id: str,
        *,
        compare_base_bom_id: Optional[str] = None,
        title: Optional[str] = None,
    ) -> Dict[str, Any]:
        """把 BOM 转化交付报告发布或增量更新至 Confluence（``POST /api/v1/integrations/confluence/publish``）。"""
        return self._data(
            self._request(
                "POST",
                "/api/v1/integrations/confluence/publish",
                json_body={
                    "connectionId": connection_id,
                    "bomFileId": bom_file_id,
                    "compareBaseBomId": compare_base_bom_id,
                    "title": title,
                },
            )
        )

    # ------------------------------------------------------------------ 换版对比与取舍（AutoBOM v2.21.0+）

    def compare_bom_versions(self, base_bom_id: str, target_bom_id: str) -> Dict[str, Any]:
        """换版对比：对比同一客户下的两份 BOM（``GET /api/v1/boms/compare``，需要 ``boms:read``）。

        报告的每一行带 ``rowKey``，之后取舍时用它指定是哪一行。
        """
        query = urllib.parse.urlencode({"baseBomId": base_bom_id, "targetBomId": target_bom_id})
        return self._data(self._request("GET", "/api/v1/boms/compare?" + query))

    def carry_over_reviews(
        self, target_bom_id: str, base_bom_id: str, *, include_refdes_moved: Optional[bool] = None
    ) -> Dict[str, Any]:
        """整批沿用旧版的人工结论到新版，引用的子 BOM 一起带过去，并记进对比记录。

        ``POST /api/v1/boms/{id}/carry-over``，需要 ``reviews:write``。返回 ``{"carryOver": {...}, "session": {...} | None}``；
        ``carryOver["subBomReferences"]`` 说的是子 BOM 的引用带得怎么样。
        """
        return self._data(
            self._request(
                "POST",
                "/api/v1/boms/%s/carry-over" % urllib.parse.quote(target_bom_id, safe=""),
                json_body={"baseBomId": base_bom_id, "includeRefdesMoved": include_refdes_moved},
            )
        )

    def list_compare_sessions(
        self,
        *,
        page: Optional[int] = None,
        limit: Optional[int] = None,
        kind: Optional[str] = None,
        status: Optional[str] = None,
        base_bom_id: Optional[str] = None,
        target_bom_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """对比记录的列表（``GET /api/v1/boms/compare/sessions``，需要 ``boms:read``）。

        ``kind`` 取 ``version`` / ``conversion`` / ``files``，``status`` 取 ``open`` / ``finalized``，``limit`` 是 1 到 100。
        返回 ``{"data": [...], "pagination": {...}}``。
        """
        params = {
            "page": page,
            "limit": limit,
            "kind": kind,
            "status": status,
            "baseBomId": base_bom_id,
            "targetBomId": target_bom_id,
        }
        query = urllib.parse.urlencode({key: value for key, value in params.items() if value is not None})
        return self._request("GET", "/api/v1/boms/compare/sessions" + ("?" + query if query else ""))

    def create_compare_session(self, base_bom_id: str, target_bom_id: str) -> Dict[str, Any]:
        """为一对版本建对比记录（已经有了就回那一条），连此刻的对比报告一起回。

        ``POST /api/v1/boms/compare/sessions``，需要 ``reviews:write``。返回 ``{"session": {...}, "report": {...}}``。
        """
        return self._data(
            self._request(
                "POST",
                "/api/v1/boms/compare/sessions",
                json_body={"baseBomId": base_bom_id, "targetBomId": target_bom_id},
            )
        )

    def get_compare_session(self, session_id: str) -> Dict[str, Any]:
        """一份对比记录：应定的行、每一行最新的取舍与全部取舍的历史（``GET /api/v1/boms/compare/sessions/{id}``）。"""
        return self._data(
            self._request("GET", "/api/v1/boms/compare/sessions/" + urllib.parse.quote(session_id, safe=""))
        )

    def decide_compare_row(
        self,
        session_id: str,
        row_key: str,
        choice: str,
        *,
        candidate_id: Optional[str] = None,
        comment: Optional[str] = None,
    ) -> Dict[str, Any]:
        """一处取舍（``POST /api/v1/boms/compare/sessions/{id}/decisions``，需要 ``reviews:write``）。

        ``choice`` 取 ``keep``（保留原始：旧版怎么定、新版这一行就怎么定）或 ``accept``（确认更改：新版这一行按新的来）。
        保留原始是沿用旧版这一行的结论，返回里可能带 ``subBomReferences``（子 BOM 的引用带得怎么样）。
        """
        if choice not in ("keep", "accept"):
            raise ValueError("choice 只能是 keep 或 accept。")
        return self._data(
            self._request(
                "POST",
                "/api/v1/boms/compare/sessions/%s/decisions" % urllib.parse.quote(session_id, safe=""),
                json_body={"rowKey": row_key, "choice": choice, "candidateId": candidate_id, "comment": comment},
            )
        )

    def revert_compare_decision(self, session_id: str, decision_id: str) -> Dict[str, Any]:
        """撤销一处取舍（``DELETE /api/v1/boms/compare/sessions/{id}/decisions/{decisionId}``，需要 ``reviews:write``）。

        只有这一行最新的一条取舍能撤销；返回撤销之后这份记录此刻的样子。
        """
        return self._data(
            self._request(
                "DELETE",
                "/api/v1/boms/compare/sessions/%s/decisions/%s"
                % (urllib.parse.quote(session_id, safe=""), urllib.parse.quote(decision_id, safe="")),
            )
        )

    def finalize_compare_session(self, session_id: str) -> Dict[str, Any]:
        """定稿一份对比记录（``POST /api/v1/boms/compare/sessions/{id}/finalize``，需要 ``reviews:write``）。应定的都定了才成。"""
        return self._data(
            self._request(
                "POST",
                "/api/v1/boms/compare/sessions/%s/finalize" % urllib.parse.quote(session_id, safe=""),
            )
        )

    # ------------------------------------------------------------------ 物料复用统计（AutoBOM v2.25.0+）

    def get_material_usage(
        self,
        material_id: str,
        *,
        page: Optional[int] = None,
        limit: Optional[int] = None,
    ) -> Dict[str, Any]:
        """一只物料的使用记录（``GET /api/v1/materials/{id}/usage``，需要 ``materials:read``）。

        返回值里 ``bomCount``（用过它的 BOM 份数，即复用次数）、``projectCount``（客户 + 项目名去重）、
        ``firstUsedAt``、``lastUsedAt`` 是使用汇总；``items`` 每一条是一次使用或撤销（``kind`` = ``add`` / ``remove``），
        带 ``projectName``、``customerName``、``bomFileId``、``bomLabel``、``quantity``、``refdesCount``、
        ``source``（``sync`` / ``backfill`` / ``mock``）与 ``occurredAt``；``pagination`` 是 ``items`` 的分页。
        """
        params: Dict[str, Any] = {}
        if page is not None:
            params["page"] = page
        if limit is not None:
            params["limit"] = limit
        query = urllib.parse.urlencode(params)
        payload = self._request(
            "GET",
            "/api/v1/materials/%s/usage" % urllib.parse.quote(material_id, safe="") + ("?" + query if query else ""),
        )
        data = self._data(payload)
        # 服务端把使用日志（items）与分页（pagination）放在统一响应包的顶层、不在 data 里：
        # _data 只取 data 会把它们丢掉，这里摊平成并列字段一起回。
        if isinstance(payload, dict) and isinstance(data, dict):
            return {**data, "items": payload.get("items"), "pagination": payload.get("pagination")}
        return data

    def revoke_compare_decision_batch(self, session_id: str, review_batch_id: str) -> Dict[str, Any]:
        """按批次整批撤销（``POST /api/v1/boms/compare/sessions/{id}/decisions/revoke-batch``，AutoBOM v2.28.0+，需要 ``reviews:write``）。

        会话鉴权要求的权限点按记录的种类算：换版对比与转换对比的记录要「BOM：人工确认」（``bom.review``），
        两个上传文件的记录要「BOM：上传转化」（``bom.import``）——绑定账号缺对应权限点时抛 :class:`AutoBOMError`（403），原因点名缺的那个。
        批次号是取舍上的 ``reviewBatchId``（整批沿用与批量处理写出的取舍一批共用一个；逐行的取舍一处一个批次号，
        撤单处请用 :meth:`revert_compare_decision`）。只追加撤销记录、不改历史、不动结论——那一批写出的结论要先经复核模块重新打开。
        一批里没有可撤销的取舍时抛 :class:`AutoBOMError`（422）。返回 ``{"session": {...}, "revokedCount": n}``。
        """
        return self._data(
            self._request(
                "POST",
                "/api/v1/boms/compare/sessions/%s/decisions/revoke-batch" % urllib.parse.quote(session_id, safe=""),
                json_body={"reviewBatchId": review_batch_id},
            )
        )

    def export_compare_session(self, session_id: str) -> Tuple[bytes, str, str]:
        """一份对比记录的 Excel 导出（``GET /api/v1/boms/compare/sessions/{id}/export``，AutoBOM v2.28.0+）。

        需要 ``boms:read`` 与 ``deliveries:write``。换版对比回「差异汇总 / 物料汇总 / 逐行差异」的工作簿，
        两个上传文件的记录回按保存的取舍合并的结果；转换对比的记录没有 Excel 导出（422）。
        返回 ``(字节, 文件名, Content-Type)``，文件名与类型照服务端登记。
        """
        return self._request_binary("GET", "/api/v1/boms/compare/sessions/%s/export" % urllib.parse.quote(session_id, safe=""))

    # ------------------------------------------------------------------ 文件管理（AutoBOM v2.28.0+）

    def list_files(
        self,
        *,
        kind: Optional[str] = None,
        customer_id: Optional[str] = None,
        from_: Optional[str] = None,
        to: Optional[str] = None,
        q: Optional[str] = None,
        page: Optional[int] = None,
        limit: Optional[int] = None,
    ) -> Dict[str, Any]:
        """文件库清单（``GET /api/v1/files``，需要 ``boms:read``）：这个密钥所属账号上传的、或按其数据范围有权看的文件。

        ``kind`` 取 ``bom``（BOM 的原始文件）或 ``compare``（对比记录里的上传文件）；``from_`` / ``to`` 是入库时间的
        ISO 8601 边界；``q`` 按文件名包含匹配。返回 ``{"data": [...], "pagination": {...}}``，
        每一项带 ``id``、``kind``、``filename``、``size``、``sha256``、``customerId``、``uploadedAt``、
        ``references``（哪份 BOM、哪条对比记录）与 ``status``（``referenced`` 被引用着、删除会被拒绝 / ``unreferenced`` 可以删）。
        """
        params = {
            "kind": kind,
            "customerId": customer_id,
            "from": from_,
            "to": to,
            "q": q,
            "page": page,
            "limit": limit,
        }
        query = urllib.parse.urlencode({key: value for key, value in params.items() if value is not None and value != ""})
        return self._request("GET", "/api/v1/files" + ("?" + query if query else ""))

    def get_file(self, file_id: str) -> Dict[str, Any]:
        """一份文件的元数据（``GET /api/v1/files/{id}``，需要 ``boms:read``）。看不见的抛 :class:`AutoBOMError`（404）。"""
        return self._data(self._request("GET", "/api/v1/files/" + urllib.parse.quote(file_id, safe="")))

    def download_file(self, file_id: str) -> Tuple[bytes, str, str]:
        """下载原件（``GET /api/v1/files/{id}/download``，需要 ``boms:read``）。

        返回 ``(字节, 文件名, Content-Type)``，文件名与类型照文件库里的登记。
        """
        return self._request_binary("GET", "/api/v1/files/%s/download" % urllib.parse.quote(file_id, safe=""))

    def delete_file(self, file_id: str) -> Dict[str, Any]:
        """删除一条文件库记录（``DELETE /api/v1/files/{id}``，AutoBOM v2.28.0+，需要 ``files:write``）。

        删除的规矩与应用一致：仍被 BOM 或对比记录引用的拒绝——抛 :class:`AutoBOMError`（422，原因里带引用条数）；
        只有不再被引用的才能删。
        """
        return self._data(self._request("DELETE", "/api/v1/files/" + urllib.parse.quote(file_id, safe="")))

    def compare_files(
        self,
        left_path: str,
        right_path: str,
        *,
        save: bool = False,
        fmt: str = "json",
        decisions: Optional[Dict[str, str]] = None,
    ) -> Any:
        """两个上传文件的直接对比（``POST /api/v1/boms/compare/files``，AutoBOM v2.28.0+）。

        需要 ``boms:write``；``fmt="xlsx"`` 时另需 ``deliveries:write``。``left_path`` 是左侧（旧 / 原始）Excel、
        ``right_path`` 是右侧（新 / 转换后）。``fmt="json"``（默认）返回逐行结果的字典（``left`` / ``right`` 的元信息加
        ``diff``，统计在 ``diff.summary``；每条差异的键是 ``diff`` 里 ``target.rowId`` 或 ``base.rowId``）；
        ``save=True`` 时另建一条对比记录，响应里带 ``sessionId`` 与 ``session``；``fmt="xlsx"`` 返回 ``(字节, 文件名, Content-Type)``：
        合并结果的 Excel，``decisions`` 是行标识 → ``base``（保留左侧）/ ``target``（采用右侧）的字典，还有没定的差异时抛
        :class:`AutoBOMError`（422）。
        """
        files = []
        for side, path in (("left", left_path), ("right", right_path)):
            with open(path, "rb") as fh:
                files.append((side, os.path.basename(path), fh.read()))
        boundary = "----AutoBOMSDK" + uuid.uuid4().hex
        parts: List[bytes] = []
        for name, filename, content in files:
            content_type = mimetypes.guess_type(filename)[0] or "application/octet-stream"
            parts.append(
                (
                    '--%s\r\nContent-Disposition: form-data; name="%s"; filename="%s"\r\n'
                    "Content-Type: %s\r\n\r\n" % (boundary, name, filename, content_type)
                ).encode("utf-8")
            )
            parts.append(content)
            parts.append(b"\r\n")
        if save:
            parts.append(('--%s\r\nContent-Disposition: form-data; name="save"\r\n\r\n1\r\n' % boundary).encode("utf-8"))
        if decisions:
            parts.append(
                (
                    '--%s\r\nContent-Disposition: form-data; name="decisions"\r\n\r\n%s\r\n'
                    % (boundary, json.dumps(decisions, ensure_ascii=False))
                ).encode("utf-8")
            )
        parts.append(("--%s--\r\n" % boundary).encode("utf-8"))
        body = b"".join(parts)
        query = "?format=xlsx" if fmt == "xlsx" else ""
        if fmt == "xlsx":
            return self._request_binary(
                "POST",
                "/api/v1/boms/compare/files" + query,
                data=body,
                headers={"Content-Type": "multipart/form-data; boundary=" + boundary},
            )
        payload = self._request(
            "POST",
            "/api/v1/boms/compare/files" + query,
            data=body,
            headers={"Content-Type": "multipart/form-data; boundary=" + boundary},
        )
        return self._data(payload)

    # ------------------------------------------------------------------ BOM 焊接（AutoBOM v2.28.0+）

    def _solder_multipart(
        self,
        files: List[Tuple[str, str, bytes]],
        fields: Dict[str, str],
    ) -> Tuple[bytes, str]:
        """把焊接上传的文件与文本字段拼成 multipart/form-data 的请求体（``placements`` 可以重复多个字段）。

        回 ``(请求体, boundary)``：Content-Type 头里要带同一个 boundary。
        """
        boundary = "----AutoBOMSDK" + uuid.uuid4().hex
        parts: List[bytes] = []
        for name, filename, content in files:
            content_type = mimetypes.guess_type(filename)[0] or "application/octet-stream"
            parts.append(
                (
                    '--%s\r\nContent-Disposition: form-data; name="%s"; filename="%s"\r\n'
                    "Content-Type: %s\r\n\r\n" % (boundary, name, filename, content_type)
                ).encode("utf-8")
            )
            parts.append(content)
            parts.append(b"\r\n")
        for key, value in fields.items():
            parts.append(
                (
                    '--%s\r\nContent-Disposition: form-data; name="%s"\r\n\r\n%s\r\n'
                    % (boundary, key, value)
                ).encode("utf-8")
            )
        parts.append(("--%s--\r\n" % boundary).encode("utf-8"))
        return b"".join(parts), boundary

    def create_solder_board(
        self,
        placements: List[str],
        *,
        bom_path: Optional[str] = None,
        outline_path: Optional[str] = None,
        ibom_html_path: Optional[str] = None,
        title: Optional[str] = None,
        customer_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """建焊接板（``POST /api/v1/solder/boards``，AutoBOM v2.28.0+，需要 ``solder:write``）。

        ``placements`` 是贴装坐标文件的路径清单（顶面一份，底面可选再一份）；``bom_path`` / ``outline_path`` /
        ``ibom_html_path`` 是可选的焊接 BOM、板框（ASCII DXF）与 InteractiveHtmlBom 导出网页（给了网页就不看贴装坐标，
        网页导出时不能开压缩）。返回 ``{"id": "…"}``，元数据与视图数据用 :meth:`get_solder_board` /
        :meth:`get_solder_board_pcbdata` 取。限制与页面相同：单个文件 10 MB、位号总数 20,000；解析失败抛
        :class:`AutoBOMError`（422，原因读得懂）。
        """
        files: List[Tuple[str, str, bytes]] = []
        for path in placements:
            with open(path, "rb") as fh:
                files.append(("placements", os.path.basename(path), fh.read()))
        for name, path in (("bom", bom_path), ("outline", outline_path), ("ibomHtml", ibom_html_path)):
            if not path:
                continue
            with open(path, "rb") as fh:
                files.append((name, os.path.basename(path), fh.read()))
        fields: Dict[str, str] = {}
        if title:
            fields["title"] = title
        if customer_id:
            fields["customerId"] = customer_id
        body, boundary = self._solder_multipart(files, fields)
        payload = self._request(
            "POST",
            "/api/v1/solder/boards",
            data=body,
            headers={"Content-Type": "multipart/form-data; boundary=" + boundary},
        )
        return self._data(payload)

    def list_solder_boards(
        self,
        *,
        q: Optional[str] = None,
        page: Optional[int] = None,
        limit: Optional[int] = None,
    ) -> Dict[str, Any]:
        """焊接板的分页列表（``GET /api/v1/solder/boards``，需要 ``solder:read``）。

        ``q`` 按标题包含匹配。返回 ``{"data": [...], "pagination": {...}}``，每项带 ``id``、``title``、``source``
        （``pick-place+bom`` / ``pick-place`` / ``ibom``）、``createdAt``、``customerId`` / ``customerName``、
        ``components``、``top``、``bottom``、``groups`` 与 ``createdBy``，新的在前。
        """
        params = {"q": q, "page": page, "limit": limit}
        query = urllib.parse.urlencode({key: value for key, value in params.items() if value is not None and value != ""})
        return self._request("GET", "/api/v1/solder/boards" + ("?" + query if query else ""))

    def get_solder_board(self, board_id: str) -> Dict[str, Any]:
        """一块焊接板的详情（``GET /api/v1/solder/boards/{id}``，需要 ``solder:read``）。

        回板子的字典：元数据、``stats``、``bbox``、左表的 ``rows``、全部位号 ``refs``、自己已焊的 ``doneRefs``
        与 ``warnings``；不含 pcbdata 本体（走 :meth:`get_solder_board_pcbdata`）。看不见的抛
        :class:`AutoBOMError`（404）。
        """
        return self._data(self._request("GET", "/api/v1/solder/boards/" + urllib.parse.quote(board_id, safe="")))["board"]

    def get_solder_board_pcbdata(self, board_id: str) -> Dict[str, Any]:
        """一块焊接板的视图数据（``GET /api/v1/solder/boards/{id}/pcbdata``，需要 ``solder:read``）。

        回 pcbdata 字典（结构与 InteractiveHtmlBom 一致，另带固定列序的 ``bom.fields``）。
        """
        return self._data(self._request("GET", "/api/v1/solder/boards/%s/pcbdata" % urllib.parse.quote(board_id, safe="")))

    def get_solder_progress(self, board_id: str) -> List[str]:
        """自己在焊接板上的进度（``GET /api/v1/solder/boards/{id}/progress``，需要 ``solder:read``）。回已焊位号的清单。"""
        return self._data(self._request("GET", "/api/v1/solder/boards/%s/progress" % urllib.parse.quote(board_id, safe="")))["done"]

    def put_solder_progress(self, board_id: str, done: List[str]) -> List[str]:
        """整行更新自己在焊接板上的进度（``PUT /api/v1/solder/boards/{id}/progress``，需要 ``solder:read``）。

        ``done`` 整个数组覆盖（不认识的位号服务端丢掉），回保存后的清单。
        """
        payload = self._request("PUT", "/api/v1/solder/boards/%s/progress" % urllib.parse.quote(board_id, safe=""), json_body={"done": done})
        return self._data(payload)["done"]

    def delete_solder_board(self, board_id: str) -> Dict[str, Any]:
        """删焊接板（``DELETE /api/v1/solder/boards/{id}``，需要 ``solder:write``）。

        只能删自己建立的板子；不是自己建立的抛 :class:`AutoBOMAuthError`（403）。
        """
        return self._data(self._request("DELETE", "/api/v1/solder/boards/" + urllib.parse.quote(board_id, safe="")))

    def create_solder_embed_token(self, board_id: str, *, hours: Optional[int] = None) -> Dict[str, Any]:
        """给一块焊接板签嵌入令牌（``POST /api/v1/solder/boards/{id}/embed-token``，需要 ``solder:read``）。

        回 ``{"token": "…", "url": "…", "expiresAt": "…"}``：``url`` 是嵌入页地址
        ``/embed/solder/{id}?token=…``，别的系统用 iframe 嵌它。``hours`` 是有效期（小时），不给默认 12 小时，最长 7 天。
        """
        return self._data(self._request("POST", "/api/v1/solder/boards/%s/embed-token" % urllib.parse.quote(board_id, safe=""), json_body={"hours": hours}))

    def _request_binary(self, method: str, path: str, *, data: Optional[bytes] = None, headers: Optional[Dict[str, str]] = None) -> Tuple[bytes, str, str]:
        """二进制下载：成功时按字节回，文件名从 Content-Disposition 里取（RFC 5987 的 ``filename*=UTF-8''`` 优先）。"""
        out: Dict[str, str] = {}
        body = self._request(method, path, data=data, headers=headers, raw_bytes=True, headers_out=out)
        disposition = out.get("Content-Disposition") or ""
        filename = ""
        utf8 = re.search(r"filename\*=UTF-8''([^;]+)", disposition, re.IGNORECASE)
        if utf8:
            filename = urllib.parse.unquote(utf8.group(1))
        else:
            plain = re.search(r'filename="?([^";]+)"?', disposition, re.IGNORECASE)
            if plain:
                filename = plain.group(1)
        return body, filename, out.get("Content-Type") or "application/octet-stream"
