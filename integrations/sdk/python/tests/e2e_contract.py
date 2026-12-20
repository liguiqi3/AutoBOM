"""Python SDK 契约验证：对着运行中的 AutoBOM 调用，由端到端用例在应用运行时拉起。

用法（全部通过环境变量传入，命令行不接收任何口令）：
    AUTOBOM_BASE_URL、AUTOBOM_API_KEY、AUTOBOM_CUSTOMER_CODE、
    AUTOBOM_BASE_BOM_ID、AUTOBOM_TARGET_BOM_ID（两份已落库且同客户的 BOM，用于导出与 ECO 差异）

只做不落库、不产生外部副作用的调用（落库转化、Excel 导入、外部系统同步由 Node SDK 的契约用例覆盖同一批路由）。
全部通过时打印 PY SDK CONTRACT OK；任何一步不符都会抛出异常，进程以非零退出。

用量与额度的契约（v0.41.0）可以单独跑：AUTOBOM_USAGE_ONLY=1 时只需要 AUTOBOM_BASE_URL、AUTOBOM_API_KEY 与
AUTOBOM_CUSTOMER_CODE；再给 AUTOBOM_QUOTA_LIMIT（这把密钥已经用完的每日转化额度）时，同时验证超限抛的是
AutoBOMQuotaExceededError、明细对得上、并且没有自动重试。v0.42.0 起同时验证用量导出成 CSV（export_usage）。
通过时打印 PY SDK USAGE CONTRACT OK。
"""

import os
import sys
import tempfile
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from autobom import AutoBOMAuthError, AutoBOMClient, AutoBOMError, AutoBOMQuotaExceededError  # noqa: E402


def usage_contract(client: AutoBOMClient, customer_code: str, quota_limit: int) -> None:
    usage = client.get_usage(days=3)
    assert usage["days"] == 3 and len(usage["history"]) == 3, usage
    assert usage["history"][-1]["day"] == usage["today"], usage
    assert usage["quotaResetsAt"].endswith("Z") and usage["timeZone"], usage
    assert set(usage["limits"]) == {"rateLimitPerMinute", "dailyConversionQuota"}, usage["limits"]
    assert "conversions" in usage["todayUsage"] and "requests" in usage["totals"], usage

    if quota_limit <= 0:
        return
    assert usage["limits"]["dailyConversionQuota"] == quota_limit, usage["limits"]
    assert usage["todayUsage"]["conversions"] == quota_limit, usage["todayUsage"]

    # 额度已经用完：转化接口回 429 + code = quota_exceeded，SDK 抛专门的异常；Retry-After 可能是几个小时，不能按它重试
    started = time.monotonic()
    try:
        client.convert(customer_code=customer_code, rows=[{"refdes": "C1", "description": "贴片电容 100nF 0603", "packageRaw": "0603", "qty": 1}])
    except AutoBOMQuotaExceededError as err:
        assert err.status == 429 and (err.limit, err.used) == (quota_limit, quota_limit), (err.status, err.limit, err.used)
        assert err.resets_at == usage["quotaResetsAt"], (err.resets_at, usage["quotaResetsAt"])
        assert err.retry_after > 0, err.retry_after
    else:
        raise AssertionError("额度用完之后转化应当抛出 AutoBOMQuotaExceededError")
    # 默认最多自动重试 3 次、每次至少等 Retry-After 秒：真的重试了不可能这么快回来
    assert time.monotonic() - started < 5, "额度超限不应自动重试"


def usage_export_contract(client: AutoBOMClient) -> None:
    """用量导出成 CSV（v0.42.0）：去掉 BOM 的文本、CRLF 换行，表头以 day 开头，最后一行是今天。"""
    usage = client.get_usage(days=3)
    csv_text = client.export_usage(days=3)
    assert isinstance(csv_text, str) and not csv_text.startswith("\ufeff"), repr(csv_text[:40])
    assert csv_text.endswith("\r\n") and "\n" not in csv_text.replace("\r\n", ""), repr(csv_text[-40:])
    lines = csv_text.split("\r\n")
    assert lines[0].startswith("day,requests,conversions,converted_rows,rate_limited,denied"), lines[0]
    assert len(lines) == 5, lines  # 表头 + 3 天 + 结尾的空行
    assert lines[-2].startswith(usage["today"] + ","), (lines[-2], usage["today"])


def main() -> int:
    base_url = os.environ["AUTOBOM_BASE_URL"]
    api_key = os.environ["AUTOBOM_API_KEY"]
    customer_code = os.environ["AUTOBOM_CUSTOMER_CODE"]

    if os.environ.get("AUTOBOM_USAGE_ONLY") == "1":
        usage_client = AutoBOMClient(base_url, api_key=api_key)
        usage_contract(usage_client, customer_code, int(os.environ.get("AUTOBOM_QUOTA_LIMIT", "0")))
        usage_export_contract(usage_client)
        print("PY SDK USAGE CONTRACT OK")
        return 0

    base_bom_id = os.environ["AUTOBOM_BASE_BOM_ID"]
    target_bom_id = os.environ["AUTOBOM_TARGET_BOM_ID"]

    client = AutoBOMClient(base_url, api_key=api_key)

    spec = client.openapi()
    assert "/convert" in spec["paths"] and "/integrations/sync-all" in spec["paths"], "OpenAPI 规范缺少预期路径"
    assert "/usage" in spec["paths"] and "/usage/export" in spec["paths"], "OpenAPI 规范缺少 /usage 或 /usage/export"

    # 这把密钥没有设每日转化额度
    usage_contract(client, customer_code, 0)
    usage_export_contract(client)

    realtime = client.convert(
        customer_code=customer_code,
        rows=[{"refdes": "C1", "description": "贴片电容 100nF 0603", "packageRaw": "0603", "qty": 1}],
    )
    assert realtime["persisted"] is False and len(realtime["rows"]) == 1, realtime

    matched = client.match_materials([{"description": "贴片电容 100nF 0603", "packageRaw": "0603"}])
    assert isinstance(matched, list) and len(matched) == 1, matched

    # BOM 必须放在请求体的 bom 字段
    odoo = client.convert_odoo_bom(
        {
            "bom_code": "PY-SDK-CONTRACT",
            "product_name": "SDK Mainboard",
            "lines": [{"product_code": "", "description": "贴片电容 100nF 0603", "product_qty": 1}],
        },
        customer_code=customer_code,
    )
    assert len(odoo["odooBom"]["bom_line_ids"]) == 1, odoo

    csv_text = client.export_bom(base_bom_id, fmt="odoo_csv")
    # Odoo 导入 CSV 的首列是 id / code，父产品列在表头里而不是开头
    assert isinstance(csv_text, str) and "product_tmpl_id/default_code" in csv_text.splitlines()[0], repr(csv_text[:80])

    exported = client.export_bom(base_bom_id, fmt="json")
    assert exported["bomFileId"] == base_bom_id, exported.get("bomFileId")

    eco = client.eco_diff(base_bom_id, target_bom_id)
    assert len(eco["ecoChangeLines"]) > 0, eco

    # 换版对比（v2.21.0）：只读的两个调用。取舍类的接口会写结论，由 Node SDK 的契约用例覆盖同一批路由
    assert "/boms/compare" in spec["paths"] and "/boms/compare/sessions" in spec["paths"], "OpenAPI 规范缺少换版对比的路径"
    compared = client.compare_bom_versions(base_bom_id, target_bom_id)
    assert compared["rows"] and all(row.get("rowKey") for row in compared["rows"]), compared.get("summary")
    sessions = client.list_compare_sessions(base_bom_id=base_bom_id, target_bom_id=target_bom_id)
    assert isinstance(sessions["data"], list) and "pagination" in sessions, sessions

    # 文件库与两个上传文件的直接对比（v2.28.0）：清单 → 元数据 → 下载原件 → 仍被引用的删不掉 → 直接对比（JSON / Excel / 存成记录）→ 导出记录
    files = client.list_files(kind="bom", limit=100)
    assert "pagination" in files and isinstance(files["data"], list), files
    wanted = {base_bom_id, target_bom_id}
    base_file = next(
        (
            item
            for item in files["data"]
            if any(ref.get("id") in wanted for ref in (item.get("references") or {}).get("boms", []))
        ),
        None,
    )
    assert base_file is not None, "文件库清单里找不到基准 BOM 的原始文件"
    meta = client.get_file(base_file["id"])
    assert meta["filename"] == base_file["filename"] and meta["status"] == "referenced", meta
    content, filename, content_type = client.download_file(base_file["id"])
    assert len(content) > 0 and filename == base_file["filename"], (len(content), filename, content_type)
    try:
        client.delete_file(base_file["id"])
    except AutoBOMError as err:
        assert err.status == 422, err.status
    else:
        raise AssertionError("仍被 BOM 引用的文件不应允许删除")
    with tempfile.TemporaryDirectory() as tmpdir:
        book = os.path.join(tmpdir, filename or "base.xlsx")
        with open(book, "wb") as fh:
            fh.write(content)
        direct = client.compare_files(book, book)
        assert "diff" in direct and "summary" in direct["diff"] and "left" in direct and "right" in direct, list(direct)
        excel_bytes, excel_name, _ = client.compare_files(book, book, fmt="xlsx")
        assert len(excel_bytes) > 0 and excel_name, (len(excel_bytes), excel_name)
        saved = client.compare_files(book, book, save=True)
        files_session_id = saved.get("sessionId")
        assert files_session_id and saved["session"]["kind"] == "files", saved
        exported, export_name, _ = client.export_compare_session(files_session_id)
        assert len(exported) > 0 and export_name, (len(exported), export_name)
        # 按批撤销：没有可撤销的批次按 422 回（有取舍时的撤销由 Node SDK 的契约用例覆盖）
        try:
            client.revoke_compare_decision_batch(files_session_id, "py-sdk-no-such-batch")
        except AutoBOMError as err:
            assert err.status == 422, err.status
        else:
            raise AssertionError("没有可撤销的批次应当回 422")

    # BOM 焊接（v2.28.0）：建板（multipart 贴装坐标）→ 列表 → 详情 → 视图数据 → 进度 → 嵌入令牌 → 删板 → 再取 404
    customer_id = os.environ.get("AUTOBOM_CUSTOMER_ID", "")
    board_title = "py-sdk-board-%d" % int(time.time() * 1000)
    with tempfile.TemporaryDirectory() as tmpdir:
        pnp_name = "pnp-%s.csv" % board_title
        pnp_path = os.path.join(tmpdir, pnp_name)
        with open(pnp_path, "w", encoding="utf-8", newline="") as fh:
            fh.write("Designator,Mid X,Mid Y,Layer,Rotation,Comment\nR1,10,0,Top,0,10k\nC1,20,5,Bottom,90,100n\n")
        board = client.create_solder_board([pnp_path], title=board_title, customer_id=customer_id or None)
        board_id = board["id"]
        try:
            listed = client.list_solder_boards(q=board_title)
            assert any(item["id"] == board_id for item in listed["data"]), listed
            detail = client.get_solder_board(board_id)
            assert detail["id"] == board_id and detail["stats"]["components"] == 2, detail.get("stats")
            assert sorted(detail["refs"]) == ["C1", "R1"], detail["refs"]
            pcbdata = client.get_solder_board_pcbdata(board_id)
            assert len(pcbdata["footprints"]) == 2, len(pcbdata["footprints"])
            assert client.get_solder_progress(board_id) == [], "新板子的进度应当是空的"
            assert client.put_solder_progress(board_id, ["R1", "NOPE"]) == ["R1"]
            assert client.get_solder_progress(board_id) == ["R1"]
            token = client.create_solder_embed_token(board_id, hours=24)
            assert token["token"] and ("/embed/solder/" + board_id) in token["url"] and token["expiresAt"], token
        finally:
            client.delete_solder_board(board_id)
        try:
            client.get_solder_board(board_id)
        except AutoBOMError as err:
            assert err.status == 404, err.status
        else:
            raise AssertionError("删掉之后的焊接板应当按 404 回")
        # 删板之后原始文件不再被引用：上传人自己的可以删，清掉这次建板留下的文件库记录
        for item in client.list_files(q=pnp_name, limit=100)["data"]:
            refs = item.get("references") or {}
            if item.get("kind") == "bom" and not refs.get("boms") and not refs.get("compareSessions") and item.get("uploadedBySelf"):
                client.delete_file(item["id"])


    # 服务端的 404 与 401 分别映射为 AutoBOMError 与 AutoBOMAuthError
    try:
        client.get_job("00000000-0000-0000-0000-000000000000")
    except AutoBOMError as err:
        assert err.status == 404, err.status
        assert not isinstance(err, AutoBOMAuthError)
    else:
        raise AssertionError("查询不存在的任务应当抛出 404")

    invalid = AutoBOMClient(base_url, api_key="abk_live_invalid_key_for_e2e")
    try:
        invalid.get_job("00000000-0000-0000-0000-000000000000")
    except AutoBOMAuthError:
        pass
    else:
        raise AssertionError("无效的 API Key 应当抛出 AutoBOMAuthError")

    print("PY SDK CONTRACT OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())
