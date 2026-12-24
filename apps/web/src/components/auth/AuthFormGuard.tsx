// 认证页表单的首屏内联脚本：脚本还没加载完成（React 还没接管）时，原生提交一律拦下。
// 表单本身已经写了 method="post"（账号与口令不会进地址栏与服务端访问日志），这段脚本再保证：
// 加载完成前按回车 / 点提交不会触发一次原生的 POST 跳转（那会得到 405 或刷新掉已填的内容），
// 也不会把口令发出去。只拦默认动作、不挡事件传递：接管之后 React 的 onSubmit 照常执行。
// 先于任何 bundle 执行，所以不能 import 别的模块；登录、注册、找回密码三页共用一份（挂在 (auth) 布局上）
export const AuthFormGuard = () => (
  <script
    dangerouslySetInnerHTML={{
      __html: `
(() => {
  document.addEventListener(
    'submit',
    (event) => {
      var form = event.target;
      if (!form || form.tagName !== 'FORM') return;
      var method = (form.getAttribute('method') || '').toLowerCase();
      if (method !== 'post') return;
      event.preventDefault();
    },
    true,
  );
})();
`,
    }}
  />
)
