// Vitest 公共设置：加载环境变量

// Load .env files
import 'dotenv/config'

// 测试进程不做表结构同步（push）。
// 本地 .env 开着 PAYLOAD_DB_PUSH（仅限开发库）：多个集成测试 worker 同时启动 Payload 时，push 发出的 DDL
// 会与其它进程里正在进行的业务事务互相等待，形成数据库自身无法检测的跨进程锁环，表现为 beforeAll 集体超时。
// 表结构由 dev server / worker 启动时同步；新增字段后若集成测试报表或列不存在，先启动一次 dev server。
process.env.PAYLOAD_DB_PUSH = 'false'
