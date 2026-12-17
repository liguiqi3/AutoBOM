---
title: 个人正则规则接口
description: 我的正则规则的增删改查：归属、适用客户与保存前的安全校验
sidebar_position: 7
---

个人正则规则属于**某个用户自己**，不进入规则版本与发布流程。它的读取同样交由 Payload REST，写方法由我们的路由处理。

## 权限模型 {#permissions}

| 角色 | 可读 | 可写 |
| --- | --- | --- |
| 普通用户 | 自己的规则 | 自己的规则 |
| 管理员、物料工程师 | 全部 | 全部（可以替他人维护，用 `owner` 指定归属人） |
| 只读审计员 | 全部 | 无 |

普通用户传入的 `owner` 会被忽略，规则始终归本人；试图把适用客户设为自己范围之外的客户会被拒绝（`403`）。

## 新建 {#create}

`POST /api/user-regex-rules`

| 字段 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `name` | string | — | 名称，必填，最多 120 字。名称里的类型词决定提取的参数类型 |
| `pattern` | string | — | 正则表达式，必填，最多 4000 字 |
| `flags` | string | `i` | 最多 8 个标志 |
| `priority` | number | `100` | 0 到 9999 |
| `enabled` | boolean | `true` | |
| `applicableCustomerIds` | string[] | `[]` | 适用客户；空数组表示适用于该用户的全部客户 |
| `owner` | string | 当前用户 | 归属用户的 ID。有「规则：维护」权限点的可以为他人指定 |

```json
{ "success": true, "id": "…" }
```

## 编辑与删除 {#update-delete}

- `PATCH /api/user-regex-rules/{id}`：上表字段（除 `owner`）均可选。
- `DELETE /api/user-regex-rules/{id}`：删除后不可恢复。

编辑时只有改动了 `pattern` 或 `flags` 才会重新做编译与回溯实测；只切换启用状态或调整优先级不触发。

## 保存时的校验 {#validation}

| 状态码 | 原因 |
| --- | --- |
| `401` / `403` | 未登录；只读审计员；不是自己的规则；或适用客户超出自己的范围 |
| `422` | 正则有语法错误，或实测超过 150 毫秒（存在严重回溯）；或该用户的规则数已达上限 **50** 条 |

## 查询 {#query}

```bash
# 我的规则
GET /api/user-regex-rules?where[owner][equals]=<userId>&sort=priority&depth=1

# 某个客户会用到的规则（未限定客户的也算）
GET /api/user-regex-rules?where[or][0][applicableCustomers][contains]=<customerId>&where[or][1][applicableCustomers][exists]=false
```

## 它在导入时怎么生效 {#pipeline}

用户上传 BOM 时，导入 Worker 会加载**该用户**为**该客户**启用的个人规则，排在共享算子库**之前**参与参数提取。这次用到了哪些个人规则会记录在导入任务的 `finalStats.parameterPatterns.personal` 里（规则 ID 与名称），事后可以复现。

规则改了以后不会自动影响已导入的 BOM；需要时对 BOM「重新解析」。

页面层面的说明见 [我的正则规则](/user-guide/my-rules)，安全检查的实现见 [正则预览与回溯防护](/dev/regex-safety)。
