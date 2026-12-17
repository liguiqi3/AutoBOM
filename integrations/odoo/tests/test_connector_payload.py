# -*- coding: utf-8 -*-
"""Odoo 插件的离线用例（不启动 Odoo、零依赖、零网络）：验证「Convert with AutoBOM」的请求内容、幂等键与大清单的异步流程。

运行（仓库根目录）：python -I integrations/odoo/tests/test_connector_payload.py
真实 Odoo 里的安装、按钮点击与服务端推送由流水线里的 Odoo 互操作作业验证，这里只守纯函数的逻辑：
- 转化会把每一行的物料换成标准物料，之后再次点击时请求内容必须与第一次完全相同，幂等键才对得上；
- 超过 500 行的清单走异步接口：提交 → 等任务完成 → 取 Odoo 格式的导出写回，等不完就交给定时任务。
  通信层换成按脚本给结果的替身、时钟换成不真等的替身，流程本身（纯函数、按钮、定时任务）跑的是插件里的真实代码。
"""

import ast
import io
import json
import sys
import types
import unittest
import urllib.error
import xml.etree.ElementTree as ElementTree
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

ADDON_MODELS = Path(__file__).resolve().parents[1] / "autobom_plm_connector" / "models"
BASE_URL = "https://autobom.example"
SYNC_URL = BASE_URL + "/api/v1/integrations/odoo/convert-bom"
ASYNC_URL = SYNC_URL + "/async"


def _install_odoo_stubs():
    """插件文件顶部 import 了 odoo；离线用例只需要字段定义能被执行，给出最小替身。"""
    if "odoo" in sys.modules and hasattr(sys.modules["odoo"], "fields"):
        return
    odoo = types.ModuleType("odoo")
    odoo._ = lambda text, *args, **kwargs: (text % args if args else text)

    class _Field:
        def __init__(self, *args, **kwargs):
            self.args, self.kwargs = args, kwargs

    odoo.api = types.SimpleNamespace(model=lambda method: method)
    odoo.fields = types.SimpleNamespace(Char=_Field, Many2one=_Field, Float=_Field)
    odoo.models = types.SimpleNamespace(Model=type("_Model", (), {}))
    exceptions = types.ModuleType("odoo.exceptions")

    class UserError(Exception):
        pass

    exceptions.UserError = UserError
    odoo.exceptions = exceptions
    sys.modules["odoo"] = odoo
    sys.modules["odoo.exceptions"] = exceptions


def _load_model_module():
    _install_odoo_stubs()
    # 直接编译源码，不走 __pycache__：改了插件之后立刻重跑，不能读到上一次留下的字节码
    source_path = ADDON_MODELS / "mrp_bom.py"
    module = types.ModuleType("autobom_mrp_bom")
    module.__file__ = str(source_path)
    exec(compile(source_path.read_text(encoding="utf-8"), str(source_path), "exec"), module.__dict__)
    return module


def _load_hooks_module():
    """安装钩子（hooks.py）只用到传进来的 env，不需要替身，同样直接编译源码。"""
    source_path = ADDON_MODELS.parent / "hooks.py"
    module = types.ModuleType("autobom_hooks")
    module.__file__ = str(source_path)
    exec(compile(source_path.read_text(encoding="utf-8"), str(source_path), "exec"), module.__dict__)
    return module


class ConnectorPayloadTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.mod = _load_model_module()
        cls.raw = SimpleNamespace(id=11, default_code="RAW-001", x_manufacturer_pn="", display_name="[RAW-001] Capacitor 100nF")
        cls.std = SimpleNamespace(
            id=22, default_code="STD-CAP-0603-100N", x_manufacturer_pn="GRM188R71C104KAALD", display_name="[STD-CAP-0603-100N] 100nF 0603"
        )

    def make_bom(self, **line_overrides):
        line = SimpleNamespace(
            id=501,
            product_id=self.raw,
            x_autobom_source_product_id=None,
            x_refdes="C1",
            x_manufacturer_pn="",
            product_qty=2,
        )
        for key, value in line_overrides.items():
            setattr(line, key, value)
        return SimpleNamespace(id=7, bom_line_ids=[line])

    def test_payload_uses_source_product_and_typed_part_number(self):
        bom = self.make_bom(x_manufacturer_pn="MPN-TYPED")
        payload = self.mod.build_lines_payload(bom)
        self.assertEqual(
            payload,
            [
                {
                    "line_id": 501,
                    "product_code": "RAW-001",
                    "manufacturer_pn": "MPN-TYPED",
                    "description": "[RAW-001] Capacitor 100nF",
                    "product_qty": 2,
                    "refdes": "C1",
                }
            ],
        )
        # 工程师没填料号时，退回到来源物料自己的厂商料号
        raw_with_mpn = SimpleNamespace(**{**vars(self.raw), "x_manufacturer_pn": "RAW-MPN"})
        bom = self.make_bom(product_id=raw_with_mpn)
        self.assertEqual(self.mod.build_lines_payload(bom)[0]["manufacturer_pn"], "RAW-MPN")

    def test_key_is_stable_across_conversion_write_back(self):
        bom = self.make_bom()
        line = bom.bom_line_ids[0]
        payload_before = self.mod.build_lines_payload(bom)
        key_before = self.mod.idempotency_key(bom.id, payload_before)

        # 模拟转化回写：物料换成标准物料、记下来源物料、解析出的料号写进结果列（工程师填的那一列不动）
        line.x_autobom_source_product_id = self.raw
        line.product_id = self.std
        line.x_autobom_resolved_pn = self.std.x_manufacturer_pn
        line.x_autobom_confidence = "high"
        line.x_autobom_score = 98.0

        payload_after = self.mod.build_lines_payload(bom)
        self.assertEqual(payload_after, payload_before)
        self.assertEqual(self.mod.idempotency_key(bom.id, payload_after), key_before)
        self.assertTrue(key_before.startswith("odoo-mrp-bom-7-1-"))
        self.assertRegex(key_before, r"^odoo-mrp-bom-7-1-[0-9a-f]{12}$")

    def test_engineer_edits_produce_a_new_key(self):
        base_key = self.mod.idempotency_key(7, self.mod.build_lines_payload(self.make_bom()))
        self.assertNotEqual(self.mod.idempotency_key(7, self.mod.build_lines_payload(self.make_bom(product_qty=3))), base_key)
        self.assertNotEqual(self.mod.idempotency_key(7, self.mod.build_lines_payload(self.make_bom(x_refdes="C1,C2"))), base_key)
        self.assertNotEqual(
            self.mod.idempotency_key(7, self.mod.build_lines_payload(self.make_bom(x_manufacturer_pn="MPN-TYPED"))), base_key
        )
        self.assertNotEqual(self.mod.idempotency_key(8, self.mod.build_lines_payload(self.make_bom())), base_key)
        two_lines = self.make_bom()
        two_lines.bom_line_ids.append(SimpleNamespace(**{**vars(two_lines.bom_line_ids[0]), "id": 502}))
        self.assertNotEqual(self.mod.idempotency_key(7, self.mod.build_lines_payload(two_lines)), base_key)

    def test_reading_the_current_product_would_break_the_key(self):
        """反向对照：按当前物料组请求（修复前的写法）时，转化一轮回写后内容就变了。"""
        bom = self.make_bom()
        line = bom.bom_line_ids[0]
        before = [(line.product_id.default_code, line.product_id.display_name)]
        line.product_id = self.std
        after = [(line.product_id.default_code, line.product_id.display_name)]
        self.assertNotEqual(before, after)

    def test_conversion_results_are_not_copied_with_the_bom(self):
        line_fields = {
            name: getattr(self.mod.MrpBomLine, name)
            for name in ("x_autobom_source_product_id", "x_autobom_resolved_pn", "x_autobom_confidence", "x_autobom_score")
        }
        for name, field in line_fields.items():
            self.assertTrue(field.kwargs.get("readonly"), name)
        self.assertIs(line_fields["x_autobom_source_product_id"].kwargs.get("copy"), False)
        self.assertIs(line_fields["x_autobom_resolved_pn"].kwargs.get("copy"), False)
        for name in ("x_autobom_id", "x_autobom_match_rate", "x_autobom_job_id"):
            field = getattr(self.mod.MrpBom, name)
            self.assertTrue(field.kwargs.get("readonly"), name)
            self.assertIs(field.kwargs.get("copy"), False, name)
        # 厂商料号是独立字段（索引、不唯一），不占用有唯一约束的原生 barcode
        self.assertTrue(self.mod.ProductProduct.x_manufacturer_pn.kwargs.get("index"))
        self.assertNotIn("barcode", vars(self.mod.ProductProduct))

    def test_manifest_installs_on_both_odoo_17_and_18(self):
        """Odoo 17 只接受 x.y.z 或 17.0.x.y，18 只接受 x.y.z 或 18.0.x.y：带别的主版本号在另一版上直接报 invalid manifest。"""
        addon_dir = ADDON_MODELS.parent
        manifest = ast.literal_eval((addon_dir / "__manifest__.py").read_text(encoding="utf-8"))
        self.assertRegex(manifest["version"], r"^\d+\.\d+\.\d+$")
        self.assertIn("mrp", manifest["depends"])
        for data_file in manifest["data"]:
            self.assertTrue((addon_dir / data_file).is_file(), data_file)
        # 定时任务里 17 专有的两个字段改在安装钩子里补，清单要登记这个钩子
        self.assertEqual(manifest["post_init_hook"], "post_init_hook")

    def test_manifest_license_is_one_odoo_accepts(self):
        """清单里的 license 必须是 Odoo 17 / 18 的 ir.module.module.license 里列出的取值。

        新建安装时 Odoo 不校验它（库里原样存着，装得上），升级（odoo-bin -u）时清单的值经 write 写回，
        不在取值清单里就直接报 Wrong value for ir.module.module.license、注册表加载失败
        （2026-12-05 在真实的 Odoo 17 上升级 1.1.0 → 1.1.1 时才发现）。
        取值清单对照两版的 odoo/addons/base/models/ir_module.py（两版相同）；仓库的许可证是 Apache-2.0，
        不在上面单列的几种里，对应的取值是 Other OSI approved licence。
        """
        addon_dir = ADDON_MODELS.parent
        manifest = ast.literal_eval((addon_dir / "__manifest__.py").read_text(encoding="utf-8"))
        accepted = {
            "GPL-2",
            "GPL-2 or any later version",
            "GPL-3",
            "GPL-3 or any later version",
            "AGPL-3",
            "LGPL-3",
            "Other OSI approved licence",
            "OEEL-1",
            "OPL-1",
            "Other proprietary",
        }
        self.assertIn(manifest["license"], accepted)
        self.assertEqual(manifest["license"], "Other OSI approved licence")

    def test_post_init_hook_sets_the_odoo_17_only_cron_fields(self):
        """17 的 numbercall 默认是 1（只跑一次）、doall 默认补跑：装完要改成不限次数、不补跑；18 没有这两个字段，什么都不写。"""
        hooks = _load_hooks_module()

        class _Env(dict):
            def __init__(self, cron):
                super().__init__({"ir.cron": cron})
                self.cron = cron

            def ref(self, xmlid):
                assert xmlid == "autobom_plm_connector.ir_cron_autobom_apply_pending", xmlid
                return self.cron

        written = []
        cron17 = SimpleNamespace(_fields={"name": object(), "numbercall": object(), "doall": object()}, write=written.append)
        hooks.post_init_hook(_Env(cron17))
        self.assertEqual(written, [{"numbercall": -1, "doall": False}])

        cron18 = SimpleNamespace(_fields={"name": object()}, write=written.append)
        hooks.post_init_hook(_Env(cron18))
        # 18 的分支读到字段清单之后就返回：不找这条定时任务、也不写
        self.assertEqual(len(written), 1)


class FakeClock:
    """替身时钟：sleep 只推进时间，不真的等待。"""

    def __init__(self):
        self.now = 0.0
        self.sleeps = []

    def __call__(self):
        return self.now

    def sleep(self, seconds):
        self.sleeps.append(seconds)
        self.now += seconds


class ScriptedTransport:
    """按顺序给出预设响应并记下每一次调用 (method, url, headers, body)；多出来的调用与没用上的响应都算失败。"""

    def __init__(self, *script):
        self.script = list(script)
        self.calls = []

    def __call__(self, method, url, headers, json_body=None):
        self.calls.append((method, url, headers, json_body))
        if not self.script:
            raise AssertionError("unexpected call: %s %s" % (method, url))
        return self.script.pop(0)

    def urls(self):
        return [(method, url) for method, url, _, _ in self.calls]

    def assert_exhausted(self, test_case):
        test_case.assertEqual(self.script, [], "scripted responses were not all used")


def make_ctx(line_count=2, **overrides):
    lines = [
        {
            "line_id": index + 1,
            "product_code": "RAW-%03d" % (index + 1),
            "manufacturer_pn": "",
            "description": "Raw part %s" % (index + 1),
            "product_qty": 1,
            "refdes": "",
        }
        for index in range(line_count)
    ]
    ctx = {
        "base_url": BASE_URL,
        "api_key": "test-key",
        "customer_code": "CUST-1",
        "bom_payload": {"bom_code": "BOM-1", "lines": lines},
        "idempotency_key": "key-1",
    }
    ctx.update(overrides)
    return ctx


def odoo_result(line_ids, unmatched=()):
    """GET /api/v1/boms/{id}/export?format=odoo_json 的 data，也就是同步接口返回的 odooBom。"""
    return {
        "schema": "odoo.mrp.bom.v1",
        "code": "BOM-1",
        "bom_line_ids": [
            {
                "sequence": index * 10,
                "external_line_id": str(line_id),
                "product_default_code": None if line_id in unmatched else "STD-%s" % line_id,
                "x_manufacturer_pn": "" if line_id in unmatched else "MPN-%s" % line_id,
                "x_autobom_confidence": "unmatched" if line_id in unmatched else "high",
                "x_autobom_score": 0.0 if line_id in unmatched else 97.5,
            }
            for index, line_id in enumerate(line_ids, start=1)
        ],
        "products_to_upsert": [
            {"default_code": "STD-%s" % line_id, "name": "Standard %s" % line_id, "manufacturer_pn": "MPN-%s" % line_id}
            for line_id in line_ids
            if line_id not in unmatched
        ],
        "summary": {
            "total_lines": len(line_ids),
            "matched_lines": len(line_ids) - len(unmatched),
            "match_rate_pct": 100.0 * (len(line_ids) - len(unmatched)) / len(line_ids),
        },
    }


def job_response(status, bom_file_id=None, errors=None):
    return 200, {"success": True, "data": {"id": "job-1", "status": status, "bomFileId": bom_file_id, "errorDetails": errors}}


ACCEPTED = (202, {"success": True, "data": {"jobId": "job-1", "status": "queued"}})


class AsyncFlowTest(unittest.TestCase):
    """异步流程的纯函数：提交、等任务、取结果、算出要写回的值。"""

    @classmethod
    def setUpClass(cls):
        cls.mod = _load_model_module()

    def test_mode_switches_to_async_above_the_sync_limit(self):
        self.assertEqual(self.mod.choose_mode(500), "sync")
        self.assertEqual(self.mod.choose_mode(501), "async")
        self.assertEqual(self.mod.SYNC_LINE_LIMIT, 500)

    def test_bom_payload_carries_the_identity_and_the_lines(self):
        product = SimpleNamespace(default_code="FG-7", display_name="[FG-7] Board")
        bom = SimpleNamespace(id=7, code="BOM-7", product_tmpl_id=product, type="phantom", product_qty=3, bom_line_ids=[])
        self.assertEqual(
            self.mod.build_bom_payload(bom),
            {"bom_code": "BOM-7", "product_code": "FG-7", "product_name": "[FG-7] Board", "type": "phantom", "product_qty": 3, "lines": []},
        )
        # 没填清单编号时退到成品编码；两者都没有（成品编码为空的清单）时用清单 ID
        bom.code = False
        self.assertEqual(self.mod.build_bom_payload(bom)["bom_code"], "FG-7")
        bom.product_tmpl_id = SimpleNamespace(default_code=False, display_name="[x] Board")
        self.assertEqual(self.mod.build_bom_payload(bom)["bom_code"], "ODOO-BOM-7")
        # 服务端只接受 normal / phantom
        bom.type = "subcontract"
        self.assertEqual(self.mod.build_bom_payload(bom)["type"], "normal")

    def test_sync_conversion_posts_to_the_sync_endpoint(self):
        result = {"bomFileId": "bom-1", "odooBom": odoo_result((1, 2))}
        transport = ScriptedTransport((200, {"success": True, "data": result}))
        self.assertEqual(self.mod.convert_sync(make_ctx(), transport), result)
        method, url, headers, body = transport.calls[0]
        self.assertEqual((method, url), ("POST", SYNC_URL))
        self.assertEqual(headers, {"Authorization": "Bearer test-key", "Idempotency-Key": "key-1"})
        self.assertEqual(body, {"customerCode": "CUST-1", "persist": True, "bom": make_ctx()["bom_payload"]})
        transport.assert_exhausted(self)

    def test_async_conversion_waits_for_the_job_and_fetches_the_odoo_export(self):
        payload = odoo_result((1, 2))
        transport = ScriptedTransport(ACCEPTED, job_response("running"), job_response("completed", "bom-9"), (200, {"success": True, "data": payload}))
        clock = FakeClock()
        outcome, result, bom_file_id = self.mod.convert_async(make_ctx(), transport, sleep=clock.sleep, clock=clock)
        self.assertEqual((outcome, result, bom_file_id), ("applied", payload, "bom-9"))
        # 提交 → 每 2 秒看一次任务 → 完成后取 Odoo 格式的导出（与同步接口返回的 odooBom 同形状）
        self.assertEqual(
            transport.urls(),
            [
                ("POST", ASYNC_URL),
                ("GET", BASE_URL + "/api/v1/jobs/job-1"),
                ("GET", BASE_URL + "/api/v1/jobs/job-1"),
                ("GET", BASE_URL + "/api/v1/boms/bom-9/export?format=odoo_json"),
            ],
        )
        self.assertEqual(clock.sleeps, [2])
        method, url, headers, body = transport.calls[0]
        self.assertEqual(headers, {"Authorization": "Bearer test-key", "Idempotency-Key": "key-1"})
        # 异步接口一律落库、不回写：请求里只有客户与清单
        self.assertEqual(body, {"customerCode": "CUST-1", "bom": make_ctx()["bom_payload"]})
        for _, _, headers, body in transport.calls[1:]:
            self.assertEqual(headers, {"Authorization": "Bearer test-key"})
            self.assertIsNone(body)
        transport.assert_exhausted(self)

    def test_async_conversion_gives_up_after_the_wait_and_reports_the_job(self):
        transport = ScriptedTransport(
            ACCEPTED,
            job_response("queued"),  # t=0
            job_response("running"),  # t=2
            job_response("running"),  # t=4：只剩 1 秒，只睡 1 秒
            job_response("running"),  # t=5：到点，交给定时任务
        )
        clock = FakeClock()
        result = self.mod.convert_async(make_ctx(), transport, wait_seconds=5, sleep=clock.sleep, clock=clock)
        self.assertEqual(result, ("pending", "job-1", None))
        self.assertEqual(clock.sleeps, [2, 2, 1])
        self.assertEqual(len(transport.calls), 5)
        transport.assert_exhausted(self)

    def test_job_already_finished_is_applied_without_sleeping(self):
        transport = ScriptedTransport((200, {"success": True, "duplicate": True, "data": {"jobId": "job-1", "jobStatus": "completed"}}),
                                      job_response("completed", "bom-9"), (200, {"success": True, "data": odoo_result((1, 2))}))
        clock = FakeClock()
        outcome, _, bom_file_id = self.mod.convert_async(make_ctx(), transport, sleep=clock.sleep, clock=clock)
        self.assertEqual((outcome, bom_file_id), ("applied", "bom-9"))
        self.assertEqual(clock.sleeps, [])

    def test_wait_seconds_zero_only_looks_once(self):
        transport = ScriptedTransport(job_response("running"))
        clock = FakeClock()
        self.assertEqual(self.mod.wait_for_job(BASE_URL, "test-key", "job-1", transport, sleep=clock.sleep, clock=clock), ("pending", None, None))
        self.assertEqual(len(transport.calls), 1)
        self.assertEqual(clock.sleeps, [])

    def test_failed_job_is_a_definitive_error_with_the_last_message(self):
        transport = ScriptedTransport(ACCEPTED, job_response("failed", errors=[{"message": "first"}, {"message": "second"}]))
        with self.assertRaises(self.mod.AutobomFlowError) as caught:
            self.mod.convert_async(make_ctx(), transport)
        self.assertTrue(caught.exception.definitive)
        self.assertIn("job-1", caught.exception.message)
        self.assertIn("failed", caught.exception.message)
        self.assertIn("second", caught.exception.message)
        self.assertNotIn("first", caught.exception.message)

    def test_cancelled_or_unknown_status_is_not_treated_as_running(self):
        for status in ("cancelled", "skipped", ""):
            with self.subTest(status=status):
                transport = ScriptedTransport(ACCEPTED, job_response(status, errors={"message": "不是数组的错误摘要"}))
                with self.assertRaises(self.mod.AutobomFlowError) as caught:
                    self.mod.convert_async(make_ctx(), transport)
                self.assertTrue(caught.exception.definitive)
                self.assertIn(status or "unknown", caught.exception.message)

    def test_completed_job_without_a_result_bom_cannot_be_applied(self):
        transport = ScriptedTransport(ACCEPTED, job_response("completed"))
        with self.assertRaises(self.mod.AutobomFlowError) as caught:
            self.mod.convert_async(make_ctx(), transport)
        self.assertTrue(caught.exception.definitive)
        self.assertIn("no longer available", caught.exception.message)
        # 没有结果 BOM 的 id 就不会去取导出
        self.assertEqual(len(transport.calls), 2)

    def test_missing_job_or_result_on_the_server_ends_the_wait(self):
        """任务或结果 BOM 在服务端被删掉（HTTP 404）：再等也不会有结果，按任务结束处理，定时任务才不会一直空转。"""
        gone = self.mod.AutobomFlowError("AutoBOM API returned HTTP 404: not found", 404)
        def transport(method, url, headers, json_body=None):
            if method == "POST":
                return ACCEPTED
            raise gone

        with self.assertRaises(self.mod.AutobomFlowError) as caught:
            self.mod.convert_async(make_ctx(), transport)
        self.assertTrue(caught.exception.definitive)
        self.assertIn("no longer exists", caught.exception.message)

        def raise_gone(method, url, headers, json_body=None):
            if url.endswith("/export?format=odoo_json"):
                raise gone
            return job_response("completed", "bom-9")

        with self.assertRaises(self.mod.AutobomFlowError) as caught:
            self.mod.wait_for_job(BASE_URL, "test-key", "job-1", raise_gone)
        self.assertTrue(caught.exception.definitive)
        self.assertIn("no longer available", caught.exception.message)

    def test_other_http_errors_stay_temporary(self):
        forbidden = self.mod.AutobomFlowError("AutoBOM API returned HTTP 403: forbidden", 403)

        def transport(*args):
            raise forbidden

        with self.assertRaises(self.mod.AutobomFlowError) as caught:
            self.mod.wait_for_job(BASE_URL, "test-key", "job-1", transport)
        self.assertFalse(caught.exception.definitive)
        self.assertEqual(caught.exception.http_status, 403)

    def test_acceptance_without_a_job_id_is_an_error(self):
        transport = ScriptedTransport((202, {"success": True, "data": {}}))
        with self.assertRaises(self.mod.AutobomFlowError) as caught:
            self.mod.convert_async(make_ctx(), transport)
        self.assertFalse(caught.exception.definitive)
        self.assertIn("no job id", caught.exception.message)
        self.assertIn("202", caught.exception.message)

    def test_products_are_created_only_when_missing_and_allowed(self):
        products = [
            {"default_code": "STD-1", "name": "Standard 1", "manufacturer_pn": "MPN-1"},
            {"default_code": "", "name": "no code"},
            {"default_code": "STD-2", "name": "", "manufacturer_pn": ""},
        ]
        self.assertEqual(
            self.mod.plan_products(products, {"STD-1": 5}, True),
            ([{"code": "STD-2", "name": "STD-2", "manufacturer_pn": ""}], {"STD-1": 5}),
        )
        self.assertEqual(self.mod.plan_products(products, {"STD-1": 5}, False), ([], {"STD-1": 5}))
        self.assertEqual(self.mod.plan_products(None, {}, True), ([], {}))

    def test_line_writes_keep_the_engineers_column_and_record_the_source_product(self):
        line = SimpleNamespace(id=501)
        lines = {"501": {"line": line, "product_id": 11, "source_product_id": None}}
        result_lines = odoo_result((501, 999))["bom_line_ids"]

        # 结果里对不上本清单的行（999）被跳过；第一次换物料之前先记下原来的物料
        plan = self.mod.plan_line_writes(result_lines, lines, {"STD-501": 22})
        self.assertEqual([target is line for target, _ in plan], [True])
        self.assertEqual(
            plan[0][1],
            {
                "x_autobom_confidence": "high",
                "x_autobom_score": 97.5,
                "x_autobom_resolved_pn": "MPN-501",
                "x_autobom_source_product_id": 11,
                "product_id": 22,
            },
        )
        # 物料已经换过、来源已经记下：来源不被覆盖
        lines["501"].update(product_id=22, source_product_id=11)
        vals = self.mod.plan_line_writes(result_lines, lines, {"STD-501": 22})[0][1]
        self.assertEqual(vals["product_id"], 22)
        self.assertNotIn("x_autobom_source_product_id", vals)
        # 第二次转化换成了另一个标准物料：来源仍是工程师最初选的那个（11），不是上一次换上的 22
        vals = self.mod.plan_line_writes(odoo_result((501,))["bom_line_ids"], lines, {"STD-501": 33})[0][1]
        self.assertEqual(vals["product_id"], 33)
        self.assertNotIn("x_autobom_source_product_id", vals)
        # 标准物料在 Odoo 里没有、也不允许新建：不动物料，只写匹配结果
        vals = self.mod.plan_line_writes(result_lines, lines, {})[0][1]
        self.assertNotIn("product_id", vals)
        self.assertEqual(vals["x_autobom_confidence"], "high")
        # 没匹配上的行
        vals = self.mod.plan_line_writes(odoo_result((501,), unmatched=(501,))["bom_line_ids"], lines, {})[0][1]
        self.assertEqual(vals, {"x_autobom_confidence": "unmatched", "x_autobom_score": 0.0})

    def test_view_and_cron_wire_the_async_flow(self):
        addon_dir = ADDON_MODELS.parent
        view = ElementTree.parse(addon_dir / "views" / "mrp_bom_views.xml").getroot()
        buttons = {button.get("name"): button for button in view.iter("button")}
        self.assertEqual(set(buttons), {"action_autobom_convert", "action_autobom_apply_result"})
        # 「Apply AutoBOM Result」只在提交过异步任务之后出现
        self.assertEqual(buttons["action_autobom_apply_result"].get("invisible"), "not x_autobom_job_id")
        self.assertEqual([field.get("name") for field in view.iter("field") if field.get("name") == "x_autobom_job_id"], ["x_autobom_job_id"])

        cron = ElementTree.parse(addon_dir / "data" / "ir_cron.xml").getroot()
        records = [record for record in cron.iter("record") if record.get("model") == "ir.cron"]
        self.assertEqual(len(records), 1)
        fields = {field.get("name"): field.text for field in records[0].iter("field")}
        self.assertEqual(fields["code"], "model._cron_autobom_apply_pending()")
        self.assertEqual((fields["interval_number"], fields["interval_type"]), ("2", "minutes"))
        self.assertEqual(records[0].find("field[@name='active']").get("eval"), "True")
        self.assertEqual(records[0].find("field[@name='model_id']").get("ref"), "mrp.model_mrp_bom")
        # numbercall / doall 在 18 里已经删了：写在这份数据文件里 18 装不上（Invalid field），只能在安装钩子里给 17 补
        self.assertNotIn("numbercall", fields)
        self.assertNotIn("doall", fields)
        self.assertTrue(callable(getattr(_load_hooks_module(), "post_init_hook", None)))
        # 视图与定时任务调用的方法都要真实存在
        for name in ("action_autobom_convert", "action_autobom_apply_result", "_cron_autobom_apply_pending"):
            self.assertTrue(callable(getattr(self.mod.MrpBom, name, None)), name)


class FakeResponse(io.BytesIO):
    def __init__(self, status, body):
        super().__init__(body)
        self.status = status


class TransportTest(unittest.TestCase):
    """通信层：请求头的形状、JSON 解析，以及 HTTP 错误 / 网络错误怎么转成给工程师看的 AutobomFlowError。"""

    @classmethod
    def setUpClass(cls):
        cls.mod = _load_model_module()

    def test_request_shape_and_json_response(self):
        seen = {}

        def fake_urlopen(request, timeout):
            seen["request"], seen["timeout"] = request, timeout
            return FakeResponse(200, b'{"success": true, "data": {"jobId": "job-1"}}')

        with mock.patch("urllib.request.urlopen", fake_urlopen):
            status, data = self.mod.urllib_transport(17)("POST", BASE_URL + "/x", {"Authorization": "Bearer k"}, {"a": 1})
        self.assertEqual((status, data), (200, {"success": True, "data": {"jobId": "job-1"}}))
        request = seen["request"]
        self.assertEqual(seen["timeout"], 17)
        self.assertEqual((request.get_method(), request.full_url), ("POST", BASE_URL + "/x"))
        self.assertEqual(request.get_header("Content-type"), "application/json")
        self.assertEqual(request.get_header("Accept"), "application/json")
        self.assertEqual(request.get_header("Authorization"), "Bearer k")
        self.assertEqual(json.loads(request.data.decode("utf-8")), {"a": 1})

    def test_get_requests_have_no_body(self):
        seen = {}

        def fake_urlopen(request, timeout):
            seen["request"] = request
            return FakeResponse(200, b"")

        with mock.patch("urllib.request.urlopen", fake_urlopen):
            self.assertEqual(self.mod.urllib_transport()("GET", BASE_URL + "/x", {"Authorization": "Bearer k"}), (200, {}))
        self.assertIsNone(seen["request"].data)

    def test_http_errors_carry_the_status_and_the_server_message(self):
        error = urllib.error.HTTPError(
            BASE_URL + "/x", 413, "Payload Too Large", None, io.BytesIO('{"message": "同步转化单次最多 500 行"}'.encode("utf-8"))
        )
        with mock.patch("urllib.request.urlopen", side_effect=error):
            with self.assertRaises(self.mod.AutobomFlowError) as caught:
                self.mod.urllib_transport()("POST", BASE_URL + "/x", {}, {})
        self.assertEqual(caught.exception.http_status, 413)
        self.assertIn("HTTP 413", caught.exception.message)
        self.assertIn("同步转化单次最多 500 行", caught.exception.message)
        self.assertFalse(caught.exception.definitive)

    def test_network_errors_are_temporary(self):
        with mock.patch("urllib.request.urlopen", side_effect=urllib.error.URLError("connection refused")):
            with self.assertRaises(self.mod.AutobomFlowError) as caught:
                self.mod.urllib_transport()("GET", BASE_URL + "/x", {})
        self.assertIn("Failed to reach AutoBOM API", caught.exception.message)
        self.assertIn("connection refused", caught.exception.message)
        self.assertEqual(caught.exception.http_status, 0)
        self.assertFalse(caught.exception.definitive)

    def test_non_json_responses_are_reported_with_the_status(self):
        with mock.patch("urllib.request.urlopen", return_value=FakeResponse(200, b"<html>login page</html>")):
            with self.assertRaises(self.mod.AutobomFlowError) as caught:
                self.mod.urllib_transport()("GET", BASE_URL + "/x", {})
        self.assertIn("not valid JSON", caught.exception.message)
        self.assertIn("HTTP 200", caught.exception.message)


# 下面是按钮与定时任务的替身环境：mrp.bom 记录只带被测方法用到的属性，被测方法直接取插件里的真实函数
class FakeProduct:
    by_id = {}

    def __init__(self, id, default_code, manufacturer_pn="", display_name=""):
        self.id = id
        if id:
            FakeProduct.by_id[id] = self
        self.default_code = default_code
        self.x_manufacturer_pn = manufacturer_pn
        self.display_name = display_name or "[%s] %s" % (default_code, default_code)

    def __bool__(self):
        # 空记录集（id 为 False）为假，与 Odoo 记录集一致
        return bool(self.id)


NO_PRODUCT = FakeProduct(False, "")


class FakeLine:
    def __init__(self, id, product):
        self.id = id
        self.product_id = product
        self.x_autobom_source_product_id = NO_PRODUCT
        self.x_refdes = ""
        self.x_manufacturer_pn = ""
        self.product_qty = 1
        self.x_autobom_resolved_pn = ""
        self.x_autobom_confidence = ""
        self.x_autobom_score = 0.0
        self.writes = []

    def write(self, vals):
        self.writes.append(dict(vals))
        for key, value in vals.items():
            # 写进去的是物料 id，读出来的是物料记录（与 Odoo 的多对一字段一致）
            setattr(self, key, FakeProduct.by_id.get(value, NO_PRODUCT) if key.endswith("product_id") and not isinstance(value, FakeProduct) else value)


class FakeProductModel:
    def __init__(self, products):
        self.products = products

    def __iter__(self):
        return iter(())

    def search(self, domain):
        wanted = domain[0][2]
        return [product for product in self.products if product.default_code in wanted]

    def create(self, vals):
        product = FakeProduct(900 + len(self.products), vals["default_code"], vals["x_manufacturer_pn"] or "", vals["name"])
        self.products.append(product)
        return product


class FakeSavepoint:
    def __enter__(self):
        return self

    def __exit__(self, *exc_info):
        return False


class FakeBom:
    _name = "mrp.bom"

    def __init__(self, env, line_count, job_id=False):
        self.env = env
        self.id = 7
        self.code = "BOM-7"
        self.product_tmpl_id = FakeProduct(3, "FG-7", display_name="[FG-7] Board")
        self.type = "normal"
        self.product_qty = 1
        self.bom_line_ids = [FakeLine(500 + index, FakeProduct(11 + index, "RAW-%03d" % index)) for index in range(line_count)]
        self.x_autobom_job_id = job_id
        self.x_autobom_id = False
        self.x_autobom_match_rate = 0.0
        self.writes = []
        self.messages = []

    def ensure_one(self):
        pass

    def write(self, vals):
        self.writes.append(dict(vals))
        for key, value in vals.items():
            setattr(self, key, value)

    def message_post(self, body):
        self.messages.append(body)


def line_ids_of(bom):
    return tuple(line.id for line in bom.bom_line_ids)


def make_env(params=None, products=None):
    config = {
        "autobom.base_url": BASE_URL,
        "autobom.api_key": "test-key",
        "autobom.customer_code": "CUST-1",
        "autobom.auto_create_products": "True",
        **(params or {}),
    }
    product_model = FakeProductModel([] if products is None else products)
    return {
        "ir.config_parameter": SimpleNamespace(sudo=lambda: SimpleNamespace(get_param=config.get)),
        "product.product": product_model,
        "cr": SimpleNamespace(savepoint=FakeSavepoint),
    }


class ConnectorActionTest(unittest.TestCase):
    """按钮（action_autobom_convert / action_autobom_apply_result）与定时任务：走同步还是异步、什么时候写回、出错时任务号留不留。"""

    @classmethod
    def setUpClass(cls):
        cls.mod = _load_model_module()
        for name in (
            "_autobom_config",
            "_autobom_notification",
            "_autobom_fail",
            "_autobom_apply_result",
            "action_autobom_convert",
            "action_autobom_apply_result",
        ):
            setattr(FakeBom, name, getattr(cls.mod.MrpBom, name))

    def setUp(self):
        self.env = make_env()

    def small_bom(self, **kwargs):
        bom = FakeBom(self.env, 2, **kwargs)
        return bom, tuple(line.id for line in bom.bom_line_ids)

    def large_bom(self, **kwargs):
        return FakeBom(self.env, self.mod.SYNC_LINE_LIMIT + 1, **kwargs)

    def test_small_bom_goes_sync_and_is_written_back_at_once(self):
        bom, line_ids = self.small_bom()
        payload_before = self.mod.build_bom_payload(bom)
        result = {"bomFileId": "bom-1", "odooBom": odoo_result(line_ids)}
        with mock.patch.object(self.mod, "convert_sync", return_value=result) as convert_sync, mock.patch.object(self.mod, "convert_async") as convert_async:
            self.assertIs(bom.action_autobom_convert(), True)
        convert_async.assert_not_called()
        self.assertEqual(convert_sync.call_args[0][0]["idempotency_key"], self.mod.idempotency_key(7, payload_before["lines"]))
        first, second = bom.bom_line_ids
        # 标准物料在 Odoo 里没有：按设置新建；换物料之前先记下来源物料
        self.assertEqual([product.default_code for product in self.env["product.product"].products], ["STD-500", "STD-501"])
        self.assertEqual((first.product_id.default_code, first.x_autobom_source_product_id.id), ("STD-500", 11))
        self.assertEqual((first.x_autobom_resolved_pn, first.x_autobom_confidence, first.x_autobom_score), ("MPN-500", "high", 97.5))
        self.assertEqual((bom.x_autobom_id, bom.x_autobom_match_rate, bom.x_autobom_job_id), ("bom-1", 100.0, False))
        self.assertIn("2/2 lines matched", bom.messages[0])
        # 写回之后再组一次请求，内容与写回之前完全相同：幂等键不变，再点按钮命中的是同一次转化
        self.assertEqual(self.mod.build_bom_payload(bom), payload_before)

    def test_standard_products_are_not_created_when_the_setting_is_off(self):
        bom, line_ids = self.small_bom()
        bom.env = make_env({"autobom.auto_create_products": "False"})
        result = {"bomFileId": "bom-1", "odooBom": odoo_result(line_ids)}
        with mock.patch.object(self.mod, "convert_sync", return_value=result):
            self.assertIs(bom.action_autobom_convert(), True)
        self.assertEqual(self.env["product.product"].products, [])
        for line in bom.bom_line_ids:
            self.assertEqual(line.writes, [{"x_autobom_confidence": "high", "x_autobom_score": 97.5, "x_autobom_resolved_pn": "MPN-%s" % line.id}])
        # 物料没换，但匹配率照常记下，工程师看得到结果
        self.assertEqual(bom.x_autobom_match_rate, 100.0)

    def test_existing_standard_products_are_reused(self):
        products = [FakeProduct(31, "STD-500"), FakeProduct(32, "STD-501")]
        bom = FakeBom(make_env(products=products), 2)
        result = {"bomFileId": "bom-1", "odooBom": odoo_result(line_ids_of(bom))}
        with mock.patch.object(self.mod, "convert_sync", return_value=result):
            bom.action_autobom_convert()
        self.assertEqual(len(products), 2)
        self.assertEqual([line.product_id.id for line in bom.bom_line_ids], [31, 32])

    def test_result_that_references_no_line_of_this_bom_is_rejected(self):
        """服务端返回里没有 external_line_id 时一行都对不上：不能只写一个匹配率就当成功，也不能为此白建一批物料。"""
        bom, _ = self.small_bom()
        result = {"bomFileId": "bom-1", "odooBom": odoo_result((999,))}
        with mock.patch.object(self.mod, "convert_sync", return_value=result):
            with self.assertRaises(self.mod.UserError) as caught:
                bom.action_autobom_convert()
        self.assertIn("none of them references a line", str(caught.exception))
        self.assertEqual(self.env["product.product"].products, [])
        self.assertEqual(bom.writes, [])

    def test_large_bom_goes_async_and_is_applied_when_the_job_finishes_in_time(self):
        bom = self.large_bom()
        payload_before = self.mod.build_bom_payload(bom)
        payload = odoo_result(line_ids_of(bom))
        with mock.patch.object(self.mod, "convert_sync") as convert_sync, mock.patch.object(
            self.mod, "convert_async", return_value=("applied", payload, "bom-9")
        ) as convert_async:
            self.assertIs(bom.action_autobom_convert(), True)
        convert_sync.assert_not_called()
        ctx = convert_async.call_args[0][0]
        self.assertEqual(len(ctx["bom_payload"]["lines"]), 501)
        self.assertEqual(ctx["idempotency_key"], self.mod.idempotency_key(7, payload_before["lines"]))
        self.assertIn("-501-", ctx["idempotency_key"])
        self.assertEqual((bom.x_autobom_id, bom.x_autobom_match_rate), ("bom-9", 100.0))
        self.assertEqual(bom.writes, [{"x_autobom_id": "bom-9", "x_autobom_match_rate": 100.0, "x_autobom_job_id": False}])

    def test_large_bom_still_running_is_handed_over_to_the_cron(self):
        bom = self.large_bom()
        with mock.patch.object(self.mod, "convert_async", return_value=("pending", "job-1", None)) as convert_async:
            action = bom.action_autobom_convert()
        self.assertEqual(bom.writes, [{"x_autobom_job_id": "job-1"}])
        # 行与匹配率都还没动；留一条留言，提示之后重新打开清单（按钮与任务号字段才会出现）
        self.assertTrue(all(line.writes == [] for line in bom.bom_line_ids))
        self.assertIn("background job job-1 (501 lines)", bom.messages[0])
        self.assertEqual(action["type"], "ir.actions.client")
        self.assertIn("submitted to AutoBOM (job job-1)", action["params"]["message"])
        self.assertEqual((action["params"]["next"]["res_model"], action["params"]["next"]["res_id"]), ("mrp.bom", 7))

    def test_conversion_error_is_shown_and_nothing_is_written(self):
        bom = self.large_bom()
        error = self.mod.AutobomFlowError("AutoBOM API returned HTTP 413: too many lines", 413)
        with mock.patch.object(self.mod, "convert_async", side_effect=error):
            with self.assertRaises(self.mod.UserError) as caught:
                bom.action_autobom_convert()
        self.assertEqual(str(caught.exception), error.message)
        self.assertEqual((bom.writes, bom.messages), ([], []))

    def test_apply_result_button_needs_a_pending_job(self):
        bom = FakeBom(self.env, 2)
        with self.assertRaises(self.mod.UserError) as caught:
            bom.action_autobom_apply_result()
        self.assertIn("no pending AutoBOM conversion", str(caught.exception))

    def test_apply_result_button_applies_a_finished_job(self):
        bom = FakeBom(self.env, 2, job_id="job-1")
        payload = odoo_result(line_ids_of(bom))
        with mock.patch.object(self.mod, "wait_for_job", return_value=("applied", payload, "bom-9")) as wait_for_job:
            self.assertIs(bom.action_autobom_apply_result(), True)
        # 只看一眼，不长时间占着请求
        self.assertEqual(wait_for_job.call_args.kwargs["wait_seconds"], self.mod.APPLY_WAIT_SECONDS)
        self.assertEqual(wait_for_job.call_args.args[1:3], ("test-key", "job-1"))
        self.assertEqual((bom.x_autobom_id, bom.x_autobom_job_id), ("bom-9", False))

    def test_apply_result_button_reports_a_running_job_without_writing(self):
        bom = FakeBom(self.env, 2, job_id="job-1")
        with mock.patch.object(self.mod, "wait_for_job", return_value=("pending", None, None)):
            action = bom.action_autobom_apply_result()
        self.assertEqual(bom.writes, [])
        self.assertEqual(action["type"], "ir.actions.client")
        self.assertIn("still converting", action["params"]["message"])

    def test_apply_result_button_drops_a_job_that_can_never_finish(self):
        bom = FakeBom(self.env, 2, job_id="job-1")
        error = self.mod.AutobomFlowError("AutoBOM conversion job job-1 ended with status failed: boom", definitive=True)
        with mock.patch.object(self.mod, "wait_for_job", side_effect=error):
            with self.assertRaises(self.mod.UserError) as caught:
                bom.action_autobom_apply_result()
        self.assertEqual(str(caught.exception), error.message)
        # 任务号清掉（按钮随之消失），原因留在留言里
        self.assertEqual(bom.writes, [{"x_autobom_job_id": False}])
        self.assertEqual(bom.messages, ["AutoBOM conversion failed: %s" % error.message])

    def test_apply_result_button_keeps_the_job_on_a_temporary_error(self):
        bom = FakeBom(self.env, 2, job_id="job-1")
        error = self.mod.AutobomFlowError("Failed to reach AutoBOM API: timeout")
        with mock.patch.object(self.mod, "wait_for_job", side_effect=error):
            with self.assertRaises(self.mod.UserError):
                bom.action_autobom_apply_result()
        self.assertEqual((bom.writes, bom.messages, bom.x_autobom_job_id), ([], [], "job-1"))

    def test_cron_applies_finished_jobs_and_keeps_the_rest(self):
        def pending(job_id):
            return FakeBom(make_env(), 2, job_id=job_id)

        done, running, failed, unreachable = pending("job-a"), pending("job-b"), pending("job-c"), pending("job-d")
        outcomes = {
            "job-a": ("applied", odoo_result(line_ids_of(done)), "bom-a"),
            "job-b": ("pending", None, None),
            "job-c": self.mod.AutobomFlowError("gone", 404, True),
            "job-d": self.mod.AutobomFlowError("down"),
        }

        def wait_for_job(base_url, api_key, job_id, transport, wait_seconds=0):
            outcome = outcomes[job_id]
            if isinstance(outcome, Exception):
                raise outcome
            return outcome

        seen = []
        runner = SimpleNamespace(
            search=lambda domain: seen.append(domain) or [done, running, failed, unreachable],
            env=SimpleNamespace(cr=done.env["cr"]),
        )
        sudo_calls = []

        def sudo():
            sudo_calls.append(True)
            return runner

        runner.sudo = sudo
        with mock.patch.object(self.mod, "wait_for_job", wait_for_job):
            self.assertIs(self.mod.MrpBom._cron_autobom_apply_pending(runner), True)
        # 只找提交过、还没写回的清单；以 sudo 执行（定时任务的执行人多半没有制造权限）
        self.assertEqual(seen, [[("x_autobom_job_id", "!=", False)]])
        self.assertEqual(sudo_calls, [True])
        self.assertEqual((done.x_autobom_id, done.x_autobom_job_id), ("bom-a", False))
        self.assertEqual((running.writes, failed.writes, unreachable.writes), ([], [{"x_autobom_job_id": False}], []))
        self.assertEqual([len(bom.messages) for bom in (done, running, failed, unreachable)], [1, 0, 1, 0])
        self.assertIn("AutoBOM conversion failed: gone", failed.messages[0])

    def test_cron_records_a_failure_inside_the_write_back_and_moves_on(self):
        first, second = FakeBom(make_env(), 2, job_id="job-a"), FakeBom(make_env(), 2, job_id="job-b")

        def wait_for_job(base_url, api_key, job_id, transport, wait_seconds=0):
            # job-a 的结果对不上清单任何一行：写回时抛 UserError
            result = odoo_result((999,) if job_id == "job-a" else line_ids_of(second))
            return "applied", result, "bom-" + job_id[-1]

        runner = SimpleNamespace(search=lambda domain: [first, second], env=SimpleNamespace(cr=first.env["cr"]))
        runner.sudo = lambda: runner
        with mock.patch.object(self.mod, "wait_for_job", wait_for_job):
            self.mod.MrpBom._cron_autobom_apply_pending(runner)
        # 一份清单出错不影响其余的；出错的清单清掉任务号、原因留在留言里，不会每 2 分钟反复报
        self.assertEqual(first.writes, [{"x_autobom_job_id": False}])
        self.assertIn("none of them references a line", first.messages[0])
        self.assertEqual((second.x_autobom_id, second.x_autobom_job_id), ("bom-b", False))


if __name__ == "__main__":
    unittest.main(verbosity=2)
