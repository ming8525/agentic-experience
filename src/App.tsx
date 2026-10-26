import { ModelConnection, useModelConnection } from "./ModelConnection.js";

export function App() {
  // Nothing consumes the connection yet; the notice hook stays wired so auth
  // transitions keep a single, observable place to invalidate future state.
  const connection = useModelConnection(() => {});
  return (
    <main className="app-shell">
      <header className="masthead">
        <a className="wordmark" href="#main-heading"><span className="brand-mark" aria-hidden="true">a</span>Agentic Workspace</a>
        <span className="stage-label">重构中 / scoped service app</span>
      </header>
      <section className="intro">
        <div>
          <p className="eyebrow">旧的建造期 UI 树已移除,新的服务契约尚未落地</p>
          <h1 id="main-heading" tabIndex={-1}>空壳:只保留模型连接与登录。</h1>
          <p>
            这一层是刻意留空的。下一步是把 Host 改写成一张能力表、用内存 fixture 实现订餐四个方法,
            再手写 A2UI 消息验证模板渲染与 Host 写数据的分工。在那之前这里不渲染任何业务界面。
          </p>
        </div>
      </section>
      <ModelConnection connection={connection} />
      <footer>登录仅验证 PKCE 与 Portal 连通性,当前没有任何对话或业务操作会调用模型。</footer>
    </main>
  );
}
