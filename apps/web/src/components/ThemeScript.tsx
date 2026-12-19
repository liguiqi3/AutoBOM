// 首屏内联主题脚本：在任何样式生效前就把 <html> 的 data-theme 写好，深色用户不闪白屏。
// 三个布局（(site)、(workbench)、(auth)）各挂一份，先于任何 bundle 执行，所以不能 import
// 别的模块——这里复刻 lib/theme.ts 的口径（清单第 195 节，需求 R6）：
//   存储键 autobom-theme，取值 'light' | 'dark' | 'auto'；没有存储值或认不出按 'auto'（跟随系统）；
//   data-theme 写解析后的 'light' / 'dark'，另写 data-theme-preference 保存原始取值；
//   'auto' 下监听系统深浅变化实时切换（React 侧的订阅接手前后都由这段兜住）。
export const ThemeScript = () => (
  <script
    dangerouslySetInnerHTML={{
      __html: `
(() => {
  var KEY = 'autobom-theme';
  var root = document.documentElement;
  var media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  var read = () => {
    try {
      var stored = window.localStorage.getItem(KEY);
      return stored === 'light' || stored === 'dark' || stored === 'auto' ? stored : 'auto';
    } catch {
      return 'auto';
    }
  };
  var apply = () => {
    var preference = read();
    var theme = preference === 'auto' ? (media && media.matches ? 'dark' : 'light') : preference;
    root.dataset.theme = theme;
    root.dataset.themePreference = preference;
  };
  try {
    apply();
  } catch {
    root.dataset.theme = 'light';
  }
  try {
    if (media && media.addEventListener) media.addEventListener('change', apply);
  } catch {}
})();
`,
    }}
  />
)
