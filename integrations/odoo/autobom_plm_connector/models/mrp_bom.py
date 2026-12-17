# -*- coding: utf-8 -*-
import hashlib
import json
import logging
import time
import urllib.error
import urllib.request

from odoo import _, api, fields, models
from odoo.exceptions import UserError

_logger = logging.getLogger(__name__)

# AutoBOM 同步转化接口（/api/v1/integrations/odoo/convert-bom）要在请求里等匹配跑完，单次最多 500 行；
# 更大的清单交给异步接口（后台流水线，单次最多 10000 行），完成后再取结果写回
SYNC_LINE_LIMIT = 500
SYNC_ENDPOINT = "/api/v1/integrations/odoo/convert-bom"
ASYNC_ENDPOINT = SYNC_ENDPOINT + "/async"
JOBS_ENDPOINT = "/api/v1/jobs"
EXPORT_ENDPOINT = "/api/v1/boms"
# 点击按钮之后在请求里最多等异步任务这么久；还没完成就先返回，由定时任务（每 2 分钟）或「Apply AutoBOM Result」按钮接着做
ASYNC_WAIT_SECONDS = 45
# 点「Apply AutoBOM Result」时最多等这么久：只看一眼，不长时间占着请求
APPLY_WAIT_SECONDS = 10
POLL_INTERVAL_SECONDS = 2
REQUEST_TIMEOUT_SECONDS = 60


class AutobomFlowError(Exception):
    """与 AutoBOM 通信出错、或后台任务失败。message 是给工程师看的文案，Odoo 层只负责转成 UserError。

    definitive 为真表示这份清单的转化已经不可能再出结果（任务失败、被取消、被删掉）：调用方据此清掉待应用的任务号；
    网络错误这类临时问题为假，任务号保留，定时任务下一轮再看。
    """

    def __init__(self, message, http_status=0, definitive=False):
        super().__init__(message)
        self.message = message
        self.http_status = http_status
        self.definitive = definitive


# 下面是不依赖 Odoo 运行环境的纯函数：仓库里的离线用例（integrations/odoo/tests/）直接拿它们验证整条流程。
# 传输层（transport）是注入进来的 (method, url, headers, json_body) -> (HTTP 状态码, 响应 JSON)
def build_lines_payload(bom):
    """把清单的行整理成 AutoBOM 转化请求里的行。

    转化过的行按来源物料组请求：转化会把 product_id 换成标准物料，直接读当前物料的话每点一次内容都不同，
    幂等键永远对不上。工程师填的 x_manufacturer_pn 是转化输入，结果写在 x_autobom_resolved_pn，两列分开。
    """
    lines_payload = []
    for line in bom.bom_line_ids:
        source = line.x_autobom_source_product_id or line.product_id
        lines_payload.append(
            {
                "line_id": line.id,
                "product_code": source.default_code or "",
                "manufacturer_pn": line.x_manufacturer_pn or source.x_manufacturer_pn or "",
                "description": source.display_name or "",
                "product_qty": line.product_qty,
                "refdes": line.x_refdes or "",
            }
        )
    return lines_payload


def build_bom_payload(bom):
    """清单在请求里的描述，同步与异步两条接口共用。"""
    return {
        "bom_code": bom.code or bom.product_tmpl_id.default_code or "ODOO-BOM-%s" % bom.id,
        "product_code": bom.product_tmpl_id.default_code or "",
        "product_name": bom.product_tmpl_id.display_name or "",
        "type": bom.type if bom.type in ("normal", "phantom") else "normal",
        "product_qty": bom.product_qty,
        "lines": build_lines_payload(bom),
    }


def idempotency_key(bom_id, lines_payload):
    """幂等键 = 清单 ID + 行数 + 行内容哈希：工程师改了某行料号或数量后重跑会立刻触发新转化，不会误命中旧结果重放。"""
    content_digest = hashlib.sha256(
        json.dumps(lines_payload, sort_keys=True, ensure_ascii=False).encode("utf-8")
    ).hexdigest()[:12]
    return "odoo-mrp-bom-%s-%s-%s" % (bom_id, len(lines_payload), content_digest)


def choose_mode(line_count):
    """同步接口有行数上限：超过就把清单交给异步接口。"""
    return "async" if line_count > SYNC_LINE_LIMIT else "sync"


def _auth_headers(api_key):
    return {"Authorization": "Bearer %s" % api_key}


def urllib_transport(timeout=REQUEST_TIMEOUT_SECONDS):
    """返回传输函数 (method, url, headers, json_body) -> (HTTP 状态码, 响应 JSON)。HTTP 错误码与网络错误都转成 AutobomFlowError。"""

    def send(method, url, headers, json_body=None):
        request = urllib.request.Request(
            url,
            data=json.dumps(json_body).encode("utf-8") if json_body is not None else None,
            headers={"Content-Type": "application/json", "Accept": "application/json", **(headers or {})},
            method=method,
        )
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                raw = response.read().decode("utf-8")
                status = response.status
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", errors="ignore")[:300]
            raise AutobomFlowError(_("AutoBOM API returned HTTP %s: %s") % (exc.code, detail), exc.code) from exc
        except Exception as exc:
            raise AutobomFlowError(_("Failed to reach AutoBOM API: %s") % str(exc)) from exc
        try:
            return status, (json.loads(raw) if raw else {})
        except ValueError as exc:
            raise AutobomFlowError(_("AutoBOM API returned a response that is not valid JSON (HTTP %s).") % status) from exc

    return send


def convert_sync(ctx, transport):
    """同步转化：返回响应里的 data（含 odooBom 与 bomFileId）。"""
    body = {"customerCode": ctx["customer_code"], "persist": True, "bom": ctx["bom_payload"]}
    headers = {**_auth_headers(ctx["api_key"]), "Idempotency-Key": ctx["idempotency_key"]}
    _status, data = transport("POST", ctx["base_url"] + SYNC_ENDPOINT, headers, body)
    return data.get("data") or {}


def job_state(base_url, api_key, job_id, transport):
    """后台任务的状态：(状态, 结果 BOM 的 id 或 None, 最近一次失败的原因)。"""
    try:
        _status, data = transport("GET", "%s%s/%s" % (base_url, JOBS_ENDPOINT, job_id), _auth_headers(api_key))
    except AutobomFlowError as exc:
        # 任务在服务端已经不存在（随 BOM 一起删掉或回滚）：再等也不会有结果，按任务结束处理，免得定时任务一直空转
        if exc.http_status == 404:
            raise AutobomFlowError(
                _("AutoBOM job %s no longer exists on the AutoBOM server. Please convert again.") % job_id,
                404,
                definitive=True,
            ) from exc
        raise
    job = data.get("data") or {}
    # 服务端失败时追加写入 errorDetails（数组，每项含 message）；状态先于原因被外部改动时不让它把这里带崩
    errors = job.get("errorDetails")
    last_error = errors[-1] if isinstance(errors, list) and errors and isinstance(errors[-1], dict) else {}
    return (
        str(job.get("status") or ""),
        str(job["bomFileId"]) if job.get("bomFileId") else None,
        str(last_error.get("message") or ""),
    )


def fetch_odoo_payload(base_url, api_key, bom_file_id, transport):
    """取任务的结果：Odoo 格式的导出，形状与同步接口返回的 odooBom 相同。"""
    try:
        status, data = transport(
            "GET", "%s%s/%s/export?format=odoo_json" % (base_url, EXPORT_ENDPOINT, bom_file_id), _auth_headers(api_key)
        )
    except AutobomFlowError as exc:
        # 任务完成了、结果 BOM 却已经被删掉或回滚：同样只能重新发起
        if exc.http_status == 404:
            raise AutobomFlowError(
                _("The result BOM %s of the AutoBOM conversion is no longer available. Please convert again.") % bom_file_id,
                404,
                definitive=True,
            ) from exc
        raise
    payload = data.get("data") or {}
    if not payload.get("bom_line_ids"):
        raise AutobomFlowError(_("AutoBOM returned no Odoo-format result for BOM %s (HTTP %s).") % (bom_file_id, status))
    return payload


def wait_for_job(base_url, api_key, job_id, transport, wait_seconds=0, sleep=time.sleep, clock=time.monotonic):
    """等后台任务完成并取回结果；wait_seconds 为 0 时只看一眼。

    返回 ("applied", odoo_payload, bom_file_id) 或 ("pending", None, None)；任务失败、被取消或被删掉时抛 AutobomFlowError。
    """
    deadline = clock() + wait_seconds
    while True:
        state, bom_file_id, reason = job_state(base_url, api_key, job_id, transport)
        if state == "completed" and bom_file_id:
            return "applied", fetch_odoo_payload(base_url, api_key, bom_file_id, transport), bom_file_id
        if state == "completed":
            # 跑完了却拿不到结果 BOM：结果被回滚或删掉了，只能重新发起
            raise AutobomFlowError(
                _("AutoBOM job %s finished but its result BOM is no longer available. Please convert again.") % job_id,
                definitive=True,
            )
        if state not in ("queued", "running"):
            raise AutobomFlowError(
                _("AutoBOM conversion job %s ended with status %s: %s") % (job_id, state or "unknown", reason or "-"),
                definitive=True,
            )
        remaining = deadline - clock()
        if remaining <= 0:
            return "pending", None, None
        sleep(min(POLL_INTERVAL_SECONDS, remaining))


def convert_async(ctx, transport, wait_seconds=ASYNC_WAIT_SECONDS, sleep=time.sleep, clock=time.monotonic):
    """异步转化：受理之后在请求里等任务完成（大清单的匹配要跑一会儿）。

    返回 ("applied", odoo_payload, bom_file_id) 或 ("pending", job_id, None)；任务失败抛 AutobomFlowError。
    """
    body = {"customerCode": ctx["customer_code"], "bom": ctx["bom_payload"]}
    headers = {**_auth_headers(ctx["api_key"]), "Idempotency-Key": ctx["idempotency_key"]}
    status, data = transport("POST", ctx["base_url"] + ASYNC_ENDPOINT, headers, body)
    accepted = data.get("data") or {}
    job_id = str(accepted.get("jobId") or "")
    if not job_id:
        raise AutobomFlowError(_("AutoBOM accepted the conversion but returned no job id (HTTP %s).") % status)
    outcome, payload, bom_file_id = wait_for_job(
        ctx["base_url"], ctx["api_key"], job_id, transport, wait_seconds=wait_seconds, sleep=sleep, clock=clock
    )
    if outcome == "applied":
        return outcome, payload, bom_file_id
    return "pending", job_id, None


def plan_products(products_to_upsert, existing_id_by_code, auto_create):
    """AutoBOM 给出的标准物料：Odoo 里已有的直接用，没有的列出来等创建（按设置决定是否新建）。

    返回 (to_create, id_by_code)；id_by_code 这时只有 Odoo 里已有的编码，新建完成后由调用方补上。
    """
    to_create = []
    id_by_code = {}
    for product in products_to_upsert or []:
        code = product.get("default_code")
        if not code:
            continue
        if code in existing_id_by_code:
            id_by_code[code] = existing_id_by_code[code]
        elif auto_create:
            to_create.append(
                {"code": code, "name": product.get("name") or code, "manufacturer_pn": product.get("manufacturer_pn") or ""}
            )
    return to_create, id_by_code


def plan_line_writes(result_lines, lines, product_id_by_code):
    """逐行算出要写回清单的值。

    lines 是 {external_line_id: {"line": 清单行记录, "product_id": 当前物料 id, "source_product_id": 已记下的来源物料 id 或 False}}；
    结果里对不上本清单任何一行的行被跳过。返回 [(清单行记录, vals)]。
    """
    plan = []
    for result_line in result_lines or []:
        target = lines.get(str(result_line.get("external_line_id") or ""))
        if target is None:
            continue
        vals = {
            "x_autobom_confidence": result_line.get("x_autobom_confidence") or "unmatched",
            "x_autobom_score": float(result_line.get("x_autobom_score") or 0.0),
        }
        # 解析出的厂商料号写在自己的结果列里；工程师填的 x_manufacturer_pn 是转化输入，保持原样
        if result_line.get("x_manufacturer_pn"):
            vals["x_autobom_resolved_pn"] = result_line["x_manufacturer_pn"]
        matched_id = product_id_by_code.get(result_line.get("product_default_code"))
        if matched_id:
            # 第一次把这一行换成标准物料之前，先记下原来选的物料
            if matched_id != target["product_id"] and not target["source_product_id"]:
                vals["x_autobom_source_product_id"] = target["product_id"]
            vals["product_id"] = matched_id
        plan.append((target["line"], vals))
    return plan


class ProductProduct(models.Model):
    _inherit = "product.product"

    # 独立保存厂商原厂料号，不写入 Odoo 原生 barcode（barcode 有唯一约束，易与条码/包装码冲突）
    x_manufacturer_pn = fields.Char(string="Manufacturer PN", index=True)


class MrpBomLine(models.Model):
    _inherit = "mrp.bom.line"

    x_refdes = fields.Char(string="RefDes")
    # 工程师自己填的厂商料号：是转化输入，插件不改它
    x_manufacturer_pn = fields.Char(string="Manufacturer PN")
    # 转化的来源物料：第一次转化时记下这一行原来选的 product.product。之后 product_id 会被换成标准物料，
    # 再点按钮时仍然按来源物料组请求，行内容哈希才不变（否则每点一次都是一次新转化，永远命中不了幂等重放）
    x_autobom_source_product_id = fields.Many2one("product.product", string="AutoBOM Source Product", readonly=True, copy=False)
    # AutoBOM 解析出的厂商料号（转化结果，与上面工程师填的那一列分开）
    x_autobom_resolved_pn = fields.Char(string="AutoBOM Manufacturer PN", readonly=True, copy=False)
    x_autobom_confidence = fields.Char(string="AutoBOM Confidence", readonly=True)
    x_autobom_score = fields.Float(string="AutoBOM Score", readonly=True)


class MrpBom(models.Model):
    _inherit = "mrp.bom"

    x_autobom_id = fields.Char(string="AutoBOM File ID", readonly=True, copy=False)
    x_autobom_match_rate = fields.Float(string="AutoBOM Match Rate (%)", readonly=True, copy=False)
    # 提交给 AutoBOM 后台、结果还没写回的转化任务（大清单走异步接口）。结果写回或任务失败后清空；
    # 定时任务每 2 分钟处理一次，也可以点「Apply AutoBOM Result」
    x_autobom_job_id = fields.Char(string="AutoBOM Job ID", readonly=True, copy=False)

    def _autobom_config(self):
        params = self.env["ir.config_parameter"].sudo()
        config = {
            "base_url": (params.get_param("autobom.base_url") or "").rstrip("/"),
            "api_key": (params.get_param("autobom.api_key") or "").strip(),
            "customer_code": (params.get_param("autobom.customer_code") or "").strip(),
            "auto_create": params.get_param("autobom.auto_create_products", "True") == "True",
        }
        if not config["base_url"] or not config["api_key"] or not config["customer_code"]:
            raise UserError(
                _("Please configure AutoBOM Server URL, API Key, and Customer Code under Settings -> Manufacturing -> AutoBOM.")
            )
        return config

    def _autobom_notification(self, message):
        """提示一句，然后重新打开这份清单：写回或提交之后，页面上的字段与按钮才是最新的。"""
        return {
            "type": "ir.actions.client",
            "tag": "display_notification",
            "params": {
                "title": _("AutoBOM"),
                "message": message,
                "type": "info",
                "sticky": False,
                "next": {
                    "type": "ir.actions.act_window",
                    "res_model": self._name,
                    "res_id": self.id,
                    "view_mode": "form",
                    "target": "main",
                },
            },
        }

    def _autobom_fail(self, message):
        self.write({"x_autobom_job_id": False})
        self.message_post(body=_("AutoBOM conversion failed: %s") % message)

    def _autobom_apply_result(self, odoo_bom, bom_file_id, auto_create):
        """把 AutoBOM 的结果写回清单：标准物料（缺的按设置新建）与逐行的匹配结果。同步与异步两条路都走这里。"""
        self.ensure_one()
        result_lines = odoo_bom.get("bom_line_ids") or []
        lines = {
            str(line.id): {
                "line": line,
                "product_id": line.product_id.id,
                "source_product_id": line.x_autobom_source_product_id.id,
            }
            for line in self.bom_line_ids
        }
        # 结果对不上本清单的任何一行：多半是服务端版本太旧、返回里没有 external_line_id。不能悄悄地只写一个匹配率就
        # 返回成功——工程师会以为物料已经换好了。先查这一条，免得为此白建一批物料
        if result_lines and not any(str(res.get("external_line_id") or "") in lines for res in result_lines):
            raise UserError(
                _(
                    "AutoBOM returned %s result line(s) but none of them references a line of this Bill of Materials. "
                    "Check that the AutoBOM server is up to date and try again."
                )
                % len(result_lines)
            )

        Product = self.env["product.product"]
        wanted = [product.get("default_code") for product in odoo_bom.get("products_to_upsert") or []]
        wanted = [code for code in wanted if code]
        # 同一个编码对应多个物料时沿用 search 的默认顺序取第一个（与此前逐个 search limit=1 的结果一致）
        existing_id_by_code = {}
        for product in Product.search([("default_code", "in", wanted)]) if wanted else Product:
            existing_id_by_code.setdefault(product.default_code, product.id)
        to_create, product_id_by_code = plan_products(odoo_bom.get("products_to_upsert"), existing_id_by_code, auto_create)
        for item in to_create:
            created = Product.create(
                {
                    "name": item["name"],
                    "default_code": item["code"],
                    "type": "consu",
                    "x_manufacturer_pn": item["manufacturer_pn"] or False,
                }
            )
            product_id_by_code[item["code"]] = created.id

        plan = plan_line_writes(result_lines, lines, product_id_by_code)
        replaced_lines = 0
        for line, vals in plan:
            if "product_id" in vals:
                replaced_lines += 1
            line.write(vals)

        summary = odoo_bom.get("summary") or {}
        self.write(
            {
                "x_autobom_id": bom_file_id or "",
                "x_autobom_match_rate": float(summary.get("match_rate_pct") or 0.0),
                "x_autobom_job_id": False,
            }
        )
        _logger.info(
            "AutoBOM conversion applied on mrp.bom %s: %s/%s lines matched, %s lines updated, %s products replaced, %s products created",
            self.id,
            summary.get("matched_lines", 0),
            summary.get("total_lines", 0),
            len(plan),
            replaced_lines,
            len(to_create),
        )

        self.message_post(
            body=_(
                "AutoBOM conversion finished: %s/%s lines matched (%.1f%%). AutoBOM ID: %s"
            )
            % (
                summary.get("matched_lines", 0),
                summary.get("total_lines", 0),
                float(summary.get("match_rate_pct") or 0.0),
                bom_file_id or "-",
            )
        )
        return True

    def action_autobom_convert(self):
        """Send current mrp.bom lines to AutoBOM and apply standardized matches.

        500 行以内走同步接口、当场写回；更大的清单交给异步接口，在请求里等一会儿，还没跑完就转给后台定时任务。
        """
        self.ensure_one()
        config = self._autobom_config()
        if not self.bom_line_ids:
            raise UserError(_("This Bill of Materials has no lines to convert."))

        bom_payload = build_bom_payload(self)
        ctx = {
            "base_url": config["base_url"],
            "api_key": config["api_key"],
            "customer_code": config["customer_code"],
            "bom_payload": bom_payload,
            "idempotency_key": idempotency_key(self.id, bom_payload["lines"]),
        }
        try:
            if choose_mode(len(bom_payload["lines"])) == "sync":
                data = convert_sync(ctx, urllib_transport())
                self._autobom_apply_result(data.get("odooBom") or {}, data.get("bomFileId") or "", config["auto_create"])
                return True
            # 已完成时结果是 Odoo 格式的导出与结果 BOM 的 id；还没完成时结果是任务号
            outcome, result, bom_file_id = convert_async(ctx, urllib_transport())
        except AutobomFlowError as exc:
            raise UserError(exc.message) from exc

        if outcome == "applied":
            self._autobom_apply_result(result, bom_file_id, config["auto_create"])
            return True

        # 还在后台跑：记下任务号，定时任务或「Apply AutoBOM Result」按钮接着把结果写回
        job_id = result
        self.write({"x_autobom_job_id": job_id})
        self.message_post(
            body=_(
                "AutoBOM conversion submitted as background job %s (%s lines). The result is applied automatically "
                "when the job finishes; you can also click \"Apply AutoBOM Result\"."
            )
            % (job_id, len(bom_payload["lines"]))
        )
        return self._autobom_notification(
            _(
                "Conversion of %s lines was submitted to AutoBOM (job %s). It keeps running in the background; "
                "the result will be applied automatically."
            )
            % (len(bom_payload["lines"]), job_id)
        )

    def action_autobom_apply_result(self):
        """把已提交的后台转化结果写回清单（提交时还没跑完的情况下用）。"""
        self.ensure_one()
        if not self.x_autobom_job_id:
            raise UserError(_("There is no pending AutoBOM conversion for this Bill of Materials."))
        config = self._autobom_config()
        try:
            outcome, payload, bom_file_id = wait_for_job(
                config["base_url"],
                config["api_key"],
                self.x_autobom_job_id,
                urllib_transport(),
                wait_seconds=APPLY_WAIT_SECONDS,
            )
        except AutobomFlowError as exc:
            if exc.definitive:
                self._autobom_fail(exc.message)
            raise UserError(exc.message) from exc
        if outcome == "pending":
            return self._autobom_notification(
                _("AutoBOM is still converting this Bill of Materials (job %s). The result will be applied automatically.")
                % self.x_autobom_job_id
            )
        self._autobom_apply_result(payload, bom_file_id, config["auto_create"])
        return True

    @api.model
    def _cron_autobom_apply_pending(self):
        """定时任务（每 2 分钟）：把提交之后还没写回的转化结果写回清单。一份清单出错只记日志，不影响其余的。"""
        # 定时任务以它的执行人身份运行（多半是 OdooBot，没有制造权限）：写回要用 sudo，
        # 转化本身是工程师当初点按钮提交的
        for bom in self.sudo().search([("x_autobom_job_id", "!=", False)]):
            try:
                with self.env.cr.savepoint():
                    config = bom._autobom_config()
                    outcome, payload, bom_file_id = wait_for_job(
                        config["base_url"], config["api_key"], bom.x_autobom_job_id, urllib_transport()
                    )
                    if outcome == "applied":
                        bom._autobom_apply_result(payload, bom_file_id, config["auto_create"])
                    continue
            except AutobomFlowError as exc:
                # 网络错误这类临时问题：任务号留着，下一轮再看
                _logger.warning("AutoBOM: pending conversion of mrp.bom %s (job %s): %s", bom.id, bom.x_autobom_job_id, exc.message)
                if not exc.definitive:
                    continue
                failure = exc.message
            except Exception as exc:  # 定时任务不能因为一份清单出错就整体回滚
                _logger.warning("AutoBOM: could not apply the pending conversion of mrp.bom %s: %s", bom.id, exc)
                failure = str(exc)
            with self.env.cr.savepoint():
                bom._autobom_fail(failure)
        return True
