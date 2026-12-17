"""Python SDK 离线冒烟测试（零网络）：用替身拦截 HTTP，验证错误映射、重复上传、限流重试与幂等键。

运行（仓库根目录）：python -I integrations/sdk/python/tests/test_sdk.py
"""

import io
import json
import os
import sys
import tempfile
import unittest
import urllib.error
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import autobom  # noqa: E402


class _Resp(io.BytesIO):
    def __init__(self, body, status=200):
        super().__init__(json.dumps(body).encode("utf-8"))
        self.status = status


class _RawResp(io.BytesIO):
    """非 JSON 的成功响应（如 CSV 文本）。"""

    def __init__(self, body, status=200):
        super().__init__(body)
        self.status = status


def _http_error(status, body, headers=None):
    return urllib.error.HTTPError(
        "https://autobom.test/x", status, "err", headers or {}, io.BytesIO(json.dumps(body).encode("utf-8"))
    )


class SdkTest(unittest.TestCase):
    def client(self):
        return autobom.AutoBOMClient("https://autobom.test/", api_key="abk_live_t", max_retries=2)

    def test_base_url_and_missing_key(self):
        self.assertEqual(self.client().base_url, "https://autobom.test")
        with mock.patch.dict(os.environ, {"AUTOBOM_API_KEY": ""}):
            with self.assertRaises(ValueError):
                autobom.AutoBOMClient("https://x")

    def test_convert_unwraps_data_and_sends_bearer(self):
        c = self.client()
        seen = {}

        def fake_urlopen(req, timeout=None):
            seen["auth"] = req.get_header("Authorization")
            seen["body"] = json.loads(req.data.decode("utf-8"))
            return _Resp({"success": True, "data": {"rows": [{"rowNo": 1, "matched": True}]}})

        with mock.patch("urllib.request.urlopen", fake_urlopen):
            res = c.convert(customer_code="ACME", rows=[{"refdes": "C1", "manufacturerPN": "X"}])
        self.assertEqual(seen["auth"], "Bearer abk_live_t")
        self.assertEqual(seen["body"]["customerCode"], "ACME")
        self.assertFalse(seen["body"]["persist"])
        self.assertTrue(res["rows"][0]["matched"])

    def test_convert_persist_sets_idempotency_key(self):
        c = self.client()
        seen = {}

        def fake_urlopen(req, timeout=None):
            seen["key"] = req.get_header("Idempotency-key")
            return _Resp({"success": True, "data": {"persisted": True}})

        with mock.patch("urllib.request.urlopen", fake_urlopen):
            c.convert(customer_id="c1", rows=[{"refdes": "R1"}], persist=True, idempotency_key="idem-1")
        self.assertEqual(seen["key"], "idem-1")

    def test_convert_validation(self):
        c = self.client()
        with self.assertRaises(ValueError):
            c.convert(rows=[{"refdes": "R1"}])
        with self.assertRaises(ValueError):
            c.convert(customer_id="c1", rows=[])

    def test_convert_async_posts_rows_with_idempotency_key(self):
        c = self.client()
        seen = {}

        def fake_urlopen(req, timeout=None):
            seen["url"] = req.full_url
            seen["key"] = req.get_header("Idempotency-key")
            seen["body"] = json.loads(req.data.decode("utf-8"))
            return _Resp(
                {"success": True, "data": {"jobId": "j9", "statusUrl": "/api/v1/jobs/j9", "rowCount": 2, "invalidRows": [], "status": "queued"}},
                status=202,
            )

        rows = [{"refdes": "C1", "manufacturerPN": "X", "qty": 2}, {"refdes": "U1", "description": "定制 IC", "externalLineId": "77"}]
        with mock.patch("urllib.request.urlopen", fake_urlopen):
            res = c.convert_async(customer_code="ACME", rows=rows, version_label="V1", project_id="p1", idempotency_key="order-1")
        self.assertTrue(seen["url"].endswith("/api/v1/convert/async"))
        self.assertEqual(seen["key"], "order-1")
        # 没传的可选参数不进请求体（服务端的 optional() 不接受 null）；行内容原样发送
        for absent in ("conversionProfileId", "matchingProfileId", "exportTemplateId", "carryOverFromBomId"):
            self.assertNotIn(absent, seen["body"])
        self.assertEqual(seen["body"]["projectId"], "p1")
        self.assertEqual(seen["body"]["versionLabel"], "V1")
        self.assertEqual(seen["body"]["rows"], rows)
        self.assertEqual(res["jobId"], "j9")
        self.assertFalse(res["duplicate"])

    def test_convert_async_duplicate_returns_existing_job(self):
        c = self.client()
        seen = {}

        def fake_urlopen(req, timeout=None):
            seen["key"] = req.get_header("Idempotency-key")
            return _Resp({"success": True, "duplicate": True, "data": {"jobId": "j9", "jobStatus": "completed", "bomFileId": "b1"}})

        # 重复提交不是错误：返回既有任务，调用方照常轮询或直接拿 bomFileId
        with mock.patch("urllib.request.urlopen", fake_urlopen):
            res = c.convert_async(customer_id="c1", rows=[{"refdes": "R1", "description": "x"}])
        self.assertIsNone(seen["key"])
        self.assertTrue(res["duplicate"])
        self.assertEqual(res["jobId"], "j9")
        self.assertEqual(res["jobStatus"], "completed")
        self.assertEqual(res["bomFileId"], "b1")

    def test_convert_async_validation(self):
        c = self.client()
        with self.assertRaises(ValueError):
            c.convert_async(rows=[{"refdes": "R1"}])
        with self.assertRaises(ValueError):
            c.convert_async(customer_code="ACME", rows=[])

    def test_auth_error_mapping(self):
        c = self.client()
        with mock.patch("urllib.request.urlopen", mock.Mock(side_effect=_http_error(401, {"message": "API 密钥无效。"}))):
            with self.assertRaises(autobom.AutoBOMAuthError) as ctx:
                c.get_job("j1")
        self.assertEqual(ctx.exception.status, 401)

    def test_generic_error_mapping(self):
        c = self.client()
        with mock.patch("urllib.request.urlopen", mock.Mock(side_effect=_http_error(422, {"message": "指定的客户不存在。"}))):
            with self.assertRaises(autobom.AutoBOMError) as ctx:
                c.get_job("j1")
        self.assertNotIsInstance(ctx.exception, autobom.AutoBOMAuthError)
        self.assertEqual(ctx.exception.status, 422)

    def test_rate_limit_retries_then_succeeds(self):
        c = self.client()
        calls = []

        def fake_urlopen(req, timeout=None):
            calls.append(1)
            if len(calls) == 1:
                raise _http_error(429, {"message": "请求过于频繁"}, {"Retry-After": "0"})
            return _Resp({"success": True, "data": {"id": "j1", "status": "queued"}})

        with mock.patch("urllib.request.urlopen", fake_urlopen), mock.patch("time.sleep", lambda _s: None):
            res = c.get_job("j1")
        self.assertEqual(len(calls), 2)
        self.assertEqual(res["status"], "queued")

    def test_rate_limit_gives_up_after_max_retries(self):
        c = self.client()
        with mock.patch(
            "urllib.request.urlopen", mock.Mock(side_effect=_http_error(429, {"message": "请求过于频繁"}))
        ), mock.patch("time.sleep", lambda _s: None):
            with self.assertRaises(autobom.AutoBOMRateLimitError):
                c.get_job("j1")

    def test_import_excel_raises_duplicate(self):
        c = self.client()
        dup = {"success": True, "duplicate": True, "data": {"bomFileId": "bom-9", "sha256": "abc"}}
        with mock.patch("urllib.request.urlopen", mock.Mock(return_value=_Resp(dup))):
            with self.assertRaises(autobom.AutoBOMDuplicateError) as ctx:
                c.import_excel(__file__, customer_code="ACME")
        self.assertEqual(ctx.exception.bom_file_id, "bom-9")
        self.assertEqual(ctx.exception.data["sha256"], "abc")

    def test_import_excel_returns_data(self):
        c = self.client()
        ok = {"success": True, "data": {"jobId": "job-1", "status": "queued"}}
        with mock.patch("urllib.request.urlopen", mock.Mock(return_value=_Resp(ok))):
            res = c.import_excel(__file__, customer_code="ACME")
        self.assertEqual(res["jobId"], "job-1")

    def test_wait_for_job_reaches_terminal_state(self):
        c = self.client()
        states = iter([{"status": "queued"}, {"status": "running"}, {"status": "completed"}])
        with mock.patch.object(c, "get_job", mock.Mock(side_effect=lambda _id: next(states))), mock.patch("time.sleep", lambda _s: None):
            res = c.wait_for_job("j1", timeout=5)
        self.assertEqual(res["status"], "completed")

    def test_wait_for_job_raises_on_failed_terminal_state(self):
        c = self.client()
        with mock.patch.object(c, "get_job", mock.Mock(return_value={"status": "failed"})), mock.patch("time.sleep", lambda _s: None):
            with self.assertRaises(autobom.AutoBOMError):
                c.wait_for_job("j1", timeout=5)

    def test_sync_all_posts_bom_id(self):
        c = self.client()
        seen = {}

        def fake_urlopen(req, timeout=None):
            seen["path"] = req.full_url
            seen["body"] = json.loads(req.data.decode("utf-8"))
            return _Resp({"success": True, "data": {"total": 2, "succeeded": 2, "failed": 0, "results": []}})

        with mock.patch("urllib.request.urlopen", fake_urlopen):
            res = c.sync_all("bom-1")
        self.assertTrue(seen["path"].endswith("/api/v1/integrations/sync-all"))
        self.assertEqual(seen["body"], {"bomFileId": "bom-1"})
        self.assertEqual(res["succeeded"], 2)


    def test_optional_params_omitted_when_none(self):
        # 服务端的校验把「没传」和「传了 null」区别对待（optional 不接受 null）：没传的可选参数不能以 None 进入请求体。
        # 2026-12-03 对着真实应用跑契约脚本时发现，省略可选参数的 convert / match_materials 全部被 422 拒绝
        c = self.client()
        seen = {}

        def fake_urlopen(req, timeout=None):
            seen["body"] = json.loads(req.data.decode("utf-8"))
            return _Resp({"success": True, "data": {"rows": []}})

        with mock.patch("urllib.request.urlopen", fake_urlopen):
            c.convert(customer_id="c1", rows=[{"refdes": "R1"}])
            convert_body = dict(seen["body"])
            c.match_materials([{"description": "贴片电容"}])
            match_body = dict(seen["body"])
            c.convert_odoo_bom({"lines": [{"description": "贴片电容"}]}, customer_id="c1")
            odoo_body = dict(seen["body"])
        for name, body in (("convert", convert_body), ("match_materials", match_body), ("convert_odoo_bom", odoo_body)):
            nulls = [key for key, value in body.items() if value is None]
            self.assertEqual(nulls, [], "%s 的请求体里出现了 null：%s" % (name, nulls))
        self.assertNotIn("customerCode", convert_body)
        self.assertNotIn("topK", match_body)
        self.assertNotIn("connectionId", odoo_body)

    def test_export_bom_odoo_csv_returns_text_without_bom(self):
        # CSV 响应不是 JSON：此前解析失败会得到 None，再被 json.dumps 成字符串 "null"
        c = self.client()
        seen = {}

        def fake_urlopen(req, timeout=None):
            seen["path"] = req.full_url
            return _RawResp(
                "\ufeffproduct_tmpl_id/default_code,bom_line_ids/product_id/default_code\nMAIN,RC0603FR-071KL\n".encode("utf-8")
            )

        with mock.patch("urllib.request.urlopen", fake_urlopen):
            text = c.export_bom("bom-1", fmt="odoo_csv")
        self.assertTrue(seen["path"].endswith("/api/v1/boms/bom-1/export?format=odoo_csv"))
        self.assertIsInstance(text, str)
        self.assertTrue(text.startswith("product_tmpl_id/default_code"))
        self.assertIn("MAIN,RC0603FR-071KL", text)

    def test_convert_odoo_bom_sends_bom_field_with_idempotency_key(self):
        # 请求体里 BOM 必须放在 bom 字段：服务端的 schema 不认 odooPayload（2026-12-03 评审时发现 SDK 发错了键名）
        c = self.client()
        seen = {}

        def fake_urlopen(req, timeout=None):
            seen["key"] = req.get_header("Idempotency-key")
            seen["body"] = json.loads(req.data.decode("utf-8"))
            return _Resp({"success": True, "data": {"odooBom": {"summary": {"total_lines": 1}}}})

        with mock.patch("urllib.request.urlopen", fake_urlopen):
            res = c.convert_odoo_bom(
                {"bom_code": "B-1", "lines": [{"product_code": "X", "product_qty": 1}]},
                customer_code="ACME", persist=True, idempotency_key="odoo-1",
            )
        self.assertEqual(seen["key"], "odoo-1")
        self.assertEqual(seen["body"]["bom"]["bom_code"], "B-1")
        self.assertNotIn("odooPayload", seen["body"])
        self.assertTrue(seen["body"]["persist"])
        self.assertEqual(res["odooBom"]["summary"]["total_lines"], 1)

    def test_convert_odoo_bom_async_posts_bom_and_omits_unset_options(self):
        c = self.client()
        seen = {}

        def fake_urlopen(req, timeout=None):
            seen["path"] = req.full_url
            seen["key"] = req.get_header("Idempotency-key")
            seen["body"] = json.loads(req.data.decode("utf-8"))
            return _Resp(
                {"success": True, "data": {"jobId": "j9", "statusUrl": "/api/v1/jobs/j9", "rowCount": 600, "invalidRows": [], "status": "queued"}},
                status=202,
            )

        bom = {"bom_code": "B-1", "lines": [{"line_id": 501, "product_code": "X", "product_qty": 1}]}
        with mock.patch("urllib.request.urlopen", fake_urlopen):
            res = c.convert_odoo_bom_async(bom, customer_code="ACME", idempotency_key="odoo-async-1")
        self.assertTrue(seen["path"].endswith("/api/v1/integrations/odoo/convert-bom/async"))
        self.assertEqual(seen["key"], "odoo-async-1")
        # 没有 persist / pushBack：行一定落库、不回写；没传的可选参数不进请求体；BOM 放在 bom 字段
        self.assertEqual(seen["body"], {"customerCode": "ACME", "bom": bom})
        self.assertEqual((res["jobId"], res["rowCount"], res["duplicate"]), ("j9", 600, False))

    def test_convert_odoo_bom_async_duplicate_returns_existing_job(self):
        c = self.client()
        seen = {}

        def fake_urlopen(req, timeout=None):
            seen["body"] = json.loads(req.data.decode("utf-8"))
            return _Resp(
                {
                    "success": True,
                    "duplicate": True,
                    "data": {"jobId": "j9", "jobStatus": "completed", "bomFileId": "b1", "exportUrl": "/api/v1/boms/b1/export?format=odoo_json"},
                }
            )

        # 重复提交不是错误：返回既有任务与 Odoo 格式的导出地址
        with mock.patch("urllib.request.urlopen", fake_urlopen):
            res = c.convert_odoo_bom_async({"lines": [{"description": "贴片电容"}]}, customer_id="c1", matching_profile_id="mp-1")
        self.assertEqual(seen["body"], {"customerId": "c1", "matchingProfileId": "mp-1", "bom": {"lines": [{"description": "贴片电容"}]}})
        self.assertTrue(res["duplicate"])
        self.assertEqual(res["jobId"], "j9")
        self.assertEqual(res["jobStatus"], "completed")
        self.assertEqual(res["exportUrl"], "/api/v1/boms/b1/export?format=odoo_json")

    def test_convert_odoo_bom_async_recipe_wait_then_export_odoo_json(self):
        """文档里的大清单做法：提交 → wait_for_job → 用 bomFileId 取 odoo_json 导出（与同步接口的 odooBom 同形状）。"""
        c = self.client()
        odoo_payload = {
            "schema": "odoo.mrp.bom.v1",
            "bom_line_ids": [{"external_line_id": "501", "product_default_code": "STD-1"}],
            "summary": {"total_lines": 1, "matched_lines": 1},
        }
        calls = []

        def fake_urlopen(req, timeout=None):
            calls.append((req.get_method(), req.full_url))
            if req.full_url.endswith("/convert-bom/async"):
                return _Resp({"success": True, "data": {"jobId": "j9", "status": "queued"}}, status=202)
            if req.full_url.endswith("/api/v1/jobs/j9"):
                return _Resp({"success": True, "data": {"id": "j9", "status": "completed", "bomFileId": "b1"}})
            if req.full_url.endswith("/api/v1/boms/b1/export?format=odoo_json"):
                return _Resp({"success": True, "data": odoo_payload})
            raise AssertionError("unexpected request: %s" % req.full_url)

        with mock.patch("urllib.request.urlopen", fake_urlopen), mock.patch("time.sleep", lambda _s: None):
            accepted = c.convert_odoo_bom_async({"lines": [{"line_id": 501}]}, customer_code="ACME")
            job = c.wait_for_job(accepted["jobId"], timeout=5)
            exported = c.export_bom(job["bomFileId"], fmt="odoo_json")
        self.assertEqual(
            calls[1:],
            [("GET", "https://autobom.test/api/v1/jobs/j9"), ("GET", "https://autobom.test/api/v1/boms/b1/export?format=odoo_json")],
        )
        self.assertEqual(exported, odoo_payload)

    def test_convert_odoo_bom_async_validation(self):
        c = self.client()
        with self.assertRaises(ValueError):
            c.convert_odoo_bom_async({"lines": [{"description": "贴片电容"}]})
        with self.assertRaises(ValueError):
            c.convert_odoo_bom_async({"lines": [{"description": "贴片电容"}]}, customer_code="ACME", push_back=True)

    def test_convert_odoo_bom_push_back_requires_connection_id(self):
        """同步接口与异步接口同一个口径：开了 push_back 就要带 connection_id，本地先拦下（服务端对此回 422）。"""
        c = self.client()
        with self.assertRaises(ValueError):
            c.convert_odoo_bom({"lines": [{"description": "贴片电容"}]}, customer_code="ACME", persist=True, push_back=True)

    def test_convert_odoo_bom_async_with_push_back(self):
        c = self.client()
        seen = {}

        def fake_urlopen(req, timeout=None):
            seen["url"] = req.full_url
            seen["body"] = json.loads(req.data.decode("utf-8"))
            return _Resp({"success": True, "data": {"jobId": "j10", "status": "queued"}})

        with mock.patch("urllib.request.urlopen", fake_urlopen):
            res = c.convert_odoo_bom_async(
                {"lines": [{"line_id": 1, "description": "100nF"}]},
                customer_code="ACME",
                push_back=True,
                connection_id="conn-odoo-1",
            )
        self.assertTrue(seen["url"].endswith("/api/v1/integrations/odoo/convert-bom/async"))
        self.assertTrue(seen["body"]["pushBack"])
        self.assertEqual(seen["body"]["connectionId"], "conn-odoo-1")
        self.assertEqual(res["jobId"], "j10")

    def test_eco_diff_posts_both_ids(self):
        c = self.client()
        seen = {}

        def fake_urlopen(req, timeout=None):
            seen["path"] = req.full_url
            seen["body"] = json.loads(req.data.decode("utf-8"))
            return _Resp({"success": True, "data": {"ecoChangeLines": [{"change_type": "add"}]}})

        with mock.patch("urllib.request.urlopen", fake_urlopen):
            res = c.eco_diff("bom-base", "bom-target")
        self.assertTrue(seen["path"].endswith("/api/v1/integrations/odoo/eco-diff"))
        self.assertEqual(seen["body"], {"baseBomId": "bom-base", "targetBomId": "bom-target"})
        self.assertEqual(res["ecoChangeLines"][0]["change_type"], "add")

    def test_retry_auto_sync_posts_optional_connection_ids(self):
        c = self.client()
        seen = {}

        def fake_urlopen(req, timeout=None):
            seen["url"] = req.full_url
            seen["body"] = json.loads(req.data.decode("utf-8"))
            return _Resp({"success": True, "data": {"retriedCount": 1, "summary": {"status": "completed"}}})

        with mock.patch("urllib.request.urlopen", fake_urlopen):
            res = c.retry_auto_sync("job-123", connection_ids=["conn-1"])
        self.assertTrue(seen["url"].endswith("/api/v1/jobs/job-123/retry-auto-sync"))
        self.assertEqual(seen["body"], {"connectionIds": ["conn-1"]})
        self.assertEqual(res["retriedCount"], 1)

    # 额度超限的服务端响应（v0.41.0）：顶层 code，明细在 details 里
    QUOTA_BODY = {
        "success": False,
        "message": "这把 API 密钥今天的转化额度已用完，等到下个自然日恢复，或请管理员调整额度。",
        "code": "quota_exceeded",
        "details": {
            "limit": 5,
            "used": 5,
            "day": "2026-12-05",
            "timeZone": "Asia/Shanghai",
            "resetsAt": "2026-12-05T16:00:00.000Z",
            "retryAfterSec": 36000,
        },
    }

    def test_quota_exceeded_is_not_retried(self):
        # 额度超限也是 429，但要等到下个自然日才恢复：不能按 Retry-After（可能是几个小时）睡下去重试
        c = self.client()
        opener = mock.Mock(side_effect=_http_error(429, SdkTest.QUOTA_BODY, {"Retry-After": "36000"}))
        with mock.patch("urllib.request.urlopen", opener), mock.patch("time.sleep") as sleeper:
            with self.assertRaises(autobom.AutoBOMQuotaExceededError) as ctx:
                c.convert(customer_code="ACME", rows=[{"refdes": "C1", "manufacturerPN": "X"}])
        self.assertEqual(opener.call_count, 1)
        sleeper.assert_not_called()
        err = ctx.exception
        self.assertIsInstance(err, autobom.AutoBOMRateLimitError)
        self.assertEqual(err.status, 429)
        self.assertEqual(err.retry_after, 36000.0)
        self.assertEqual((err.limit, err.used), (5, 5))
        self.assertEqual(err.resets_at, "2026-12-05T16:00:00.000Z")
        self.assertEqual(err.body["code"], "quota_exceeded")

    def test_quota_exceeded_without_retries_left_is_typed_the_same(self):
        # max_retries=0 时没有重试可跳过，异常类型与明细也要一样
        c = autobom.AutoBOMClient("https://autobom.test/", api_key="abk_live_t", max_retries=0)
        with mock.patch(
            "urllib.request.urlopen", mock.Mock(side_effect=_http_error(429, SdkTest.QUOTA_BODY, {"Retry-After": "36000"}))
        ), mock.patch("time.sleep") as sleeper:
            with self.assertRaises(autobom.AutoBOMQuotaExceededError) as ctx:
                c.convert(customer_code="ACME", rows=[{"refdes": "C1", "manufacturerPN": "X"}])
        sleeper.assert_not_called()
        self.assertEqual((ctx.exception.limit, ctx.exception.used), (5, 5))
        self.assertEqual(ctx.exception.retry_after, 36000.0)

    def test_plain_rate_limit_is_not_a_quota_error(self):
        # 不带 code 的 429 仍是普通的限流错误（会按 Retry-After 重试）
        c = self.client()
        with mock.patch(
            "urllib.request.urlopen", mock.Mock(side_effect=_http_error(429, {"message": "请求过于频繁"}))
        ), mock.patch("time.sleep", lambda _s: None):
            with self.assertRaises(autobom.AutoBOMRateLimitError) as ctx:
                c.get_job("j1")
        self.assertNotIsInstance(ctx.exception, autobom.AutoBOMQuotaExceededError)

    def test_get_usage_requests_days_and_unwraps_data(self):
        c = self.client()
        seen = {}

        def fake_urlopen(req, timeout=None):
            seen["url"] = req.full_url
            return _Resp(
                {
                    "success": True,
                    "data": {
                        "today": "2026-12-05",
                        "limits": {"rateLimitPerMinute": 120, "dailyConversionQuota": 100},
                        "todayUsage": {"conversions": 3},
                        "history": [],
                    },
                }
            )

        with mock.patch("urllib.request.urlopen", fake_urlopen):
            res = c.get_usage(days=14)
        self.assertTrue(seen["url"].endswith("/api/v1/usage?days=14"))
        self.assertEqual(res["limits"]["dailyConversionQuota"], 100)
        self.assertEqual(res["todayUsage"]["conversions"], 3)

    def test_get_usage_validates_days(self):
        c = self.client()
        opener = mock.Mock()
        with mock.patch("urllib.request.urlopen", opener):
            for bad in (0, 91, -1):
                with self.assertRaises(ValueError):
                    c.get_usage(days=bad)
        opener.assert_not_called()

    def test_export_usage_requests_days_and_returns_text_without_bom(self):
        c = self.client()
        seen = {}

        def fake_urlopen(req, timeout=None):
            seen["url"] = req.full_url
            return _RawResp("\ufeffday,requests,conversions\r\n2026-12-05,12,3\r\n".encode("utf-8"))

        with mock.patch("urllib.request.urlopen", fake_urlopen):
            text = c.export_usage(days=30)
        self.assertTrue(seen["url"].endswith("/api/v1/usage/export?days=30"))
        self.assertEqual(text, "day,requests,conversions\r\n2026-12-05,12,3\r\n")

    def test_export_usage_default_days_and_validation(self):
        c = self.client()
        opener = mock.Mock(return_value=_RawResp("day,requests\r\n".encode("utf-8")))
        with mock.patch("urllib.request.urlopen", opener):
            self.assertEqual(c.export_usage(), "day,requests\r\n")
            for bad in (0, 91, -1):
                with self.assertRaises(ValueError):
                    c.export_usage(days=bad)
        self.assertEqual(opener.call_count, 1)
        self.assertTrue(opener.call_args[0][0].full_url.endswith("/api/v1/usage/export?days=7"))


if __name__ == "__main__":
    unittest.main()
