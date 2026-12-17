"""Python SDK 异步转化契约验证：对着运行中的 AutoBOM（含正在运行的 Worker）调用，由端到端用例在应用运行时拉起。

用法（全部通过环境变量传入，命令行不接收任何口令）：
    AUTOBOM_BASE_URL、AUTOBOM_API_KEY、AUTOBOM_CUSTOMER_CODE、AUTOBOM_MATERIAL_PN（该客户下一条能按料号匹配上的物料）

与 e2e_contract.py 不同，这里会落库 BOM 转化任务（异步转化必然落库）：先是 JSON 行的 convert_async，再是 Odoo 清单的
convert_odoo_bom_async。每个任务受理后立刻打印 ASYNC_JOB_ID=<jobId>，任务完成后打印 ASYNC_BOM_FILE_ID=<bomFileId>，
调用方按打印出来的全部 ID 清理。全部通过时打印 PY SDK ASYNC CONTRACT OK；任何一步不符都会抛出异常，进程以非零退出。
"""

import os
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from autobom import AutoBOMClient  # noqa: E402


def main() -> int:
    base_url = os.environ["AUTOBOM_BASE_URL"]
    api_key = os.environ["AUTOBOM_API_KEY"]
    customer_code = os.environ["AUTOBOM_CUSTOMER_CODE"]
    material_pn = os.environ["AUTOBOM_MATERIAL_PN"]

    client = AutoBOMClient(base_url, api_key=api_key)

    spec = client.openapi()
    assert "/convert/async" in spec["paths"], "OpenAPI 规范缺少 /convert/async"

    rows = [
        {"refdes": "C1,C2", "manufacturerPN": material_pn, "description": "100nF 16V 0603", "packageRaw": "0603", "qty": 2, "externalLineId": "py-501"},
        {"refdes": "U9", "description": "PY SDK 定制电源 IC", "qty": 1},
        # 三个可匹配字段都没有：受理时就会报出这个行号
        {"refdes": "J7", "qty": 1},
    ]
    key = "py-sdk-async-%d" % time.time_ns()
    accepted = client.convert_async(customer_code=customer_code, version_label="PY-SDK-ASYNC", rows=rows, idempotency_key=key)
    assert accepted["duplicate"] is False and accepted["jobId"], accepted
    assert accepted["rowCount"] == 3 and accepted["invalidRows"] == [3], accepted
    assert accepted["statusUrl"].endswith(accepted["jobId"]), accepted
    job_id = accepted["jobId"]
    print("ASYNC_JOB_ID=" + job_id)

    done = client.wait_for_job(job_id, timeout=150.0, poll_interval=1.0)
    assert done["status"] == "completed", done
    assert done["inputFormat"] == "json" and done["versionLabel"] == "PY-SDK-ASYNC", done
    result = done["result"]
    assert result["rowCount"] == 2 and result["matchedRows"] == 1 and result["pendingRows"] == 1, result
    bom_file_id = done["bomFileId"]
    print("ASYNC_BOM_FILE_ID=" + bom_file_id)

    payload = client.export_bom(bom_file_id, fmt="odoo_json")
    # 外部行引用原样回到导出结果里；没给的行没有这个键
    assert [line.get("external_line_id") for line in payload["bom_line_ids"]] == ["py-501", None], payload["bom_line_ids"]
    assert payload["bom_line_ids"][0]["product_default_code"] == material_pn, payload["bom_line_ids"][0]

    # 同一个幂等键重复提交：不重复受理，返回既有任务与结果 BOM
    replay = client.convert_async(customer_code=customer_code, version_label="PY-SDK-ASYNC", rows=rows, idempotency_key=key)
    assert replay["duplicate"] is True and replay["jobId"] == job_id, replay
    assert replay["jobStatus"] == "completed" and replay["bomFileId"] == bom_file_id, replay

    # Odoo 清单的异步转化（v0.35.0）：与同步接口入参相同，同一条后台流水线；结果是 Odoo 格式的导出，
    # 清单行的 line_id 原样回到 external_line_id 里
    spec = client.openapi()
    assert "/integrations/odoo/convert-bom/async" in spec["paths"], "OpenAPI 规范缺少 /integrations/odoo/convert-bom/async"
    odoo_bom = {
        "bom_code": "PY-SDK-ODOO-ASYNC-%d" % time.time_ns(),
        "product_code": "PY-SDK-ODOO-FG",
        "product_name": "PY SDK Odoo 异步整机",
        "type": "normal",
        "product_qty": 1,
        "lines": [
            {"line_id": 501, "product_code": "RAW-CAP", "manufacturer_pn": material_pn, "description": "100nF 16V 0603", "product_qty": 2, "refdes": "C1,C2"},
            {"line_id": 502, "product_code": "RAW-IC", "description": "PY SDK 定制电源 IC", "product_qty": 1, "refdes": "U9"},
        ],
    }
    odoo_key = "py-sdk-odoo-async-%d" % time.time_ns()
    odoo_accepted = client.convert_odoo_bom_async(odoo_bom, customer_code=customer_code, idempotency_key=odoo_key)
    assert odoo_accepted["duplicate"] is False and odoo_accepted["jobId"], odoo_accepted
    assert odoo_accepted["rowCount"] == 2 and odoo_accepted["invalidRows"] == [], odoo_accepted
    print("ASYNC_JOB_ID=" + odoo_accepted["jobId"])
    odoo_done = client.wait_for_job(odoo_accepted["jobId"], timeout=150.0, poll_interval=1.0)
    assert odoo_done["status"] == "completed", odoo_done
    print("ASYNC_BOM_FILE_ID=" + odoo_done["bomFileId"])
    odoo_payload = client.export_bom(odoo_done["bomFileId"], fmt="odoo_json")
    assert odoo_payload["schema"] == "odoo.mrp.bom.v1", odoo_payload.get("schema")
    assert odoo_payload["code"] == odoo_bom["bom_code"], odoo_payload["code"]
    assert [line.get("external_line_id") for line in odoo_payload["bom_line_ids"]] == ["501", "502"], odoo_payload["bom_line_ids"]
    assert odoo_payload["bom_line_ids"][0]["product_default_code"] == material_pn, odoo_payload["bom_line_ids"][0]
    assert odoo_payload["summary"]["total_lines"] == 2 and odoo_payload["summary"]["matched_lines"] == 1, odoo_payload["summary"]
    odoo_replay = client.convert_odoo_bom_async(odoo_bom, customer_code=customer_code, idempotency_key=odoo_key)
    assert odoo_replay["duplicate"] is True and odoo_replay["jobId"] == odoo_accepted["jobId"], odoo_replay
    assert odoo_replay["exportUrl"].endswith("/boms/%s/export?format=odoo_json" % odoo_done["bomFileId"]), odoo_replay

    print("PY SDK ASYNC CONTRACT OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())
