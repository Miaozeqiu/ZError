import { installWorkspaceEventBuffer } from './services/ui/workspaceEvents';
import { startAgentRuntime } from './services/agent/runtime';
import { createApp } from "vue";
import "./styles/themes.css";
import "./styles/settings-form.css";
import App from "./App.vue";
import { initGlobalTheme } from "./composables/useTheme";

// 仅拦截应用文档的原生右键菜单。捕获阶段取消默认动作，仍让组件处理选区、输入框和业务菜单。
const preventWebviewMenu = (event: Event) => event.preventDefault();
document.addEventListener('contextmenu', preventWebviewMenu, true);
import.meta.hot?.dispose(() => document.removeEventListener('contextmenu', preventWebviewMenu, true));

// 等待Tauri初始化完成
async function initApp() {
  // 检查是否在Tauri环境中
  if (typeof window !== 'undefined' && window.__TAURI__) {
    // 等待Tauri完全初始化
    await new Promise(resolve => {
      if (window.__TAURI_INTERNALS__) {
        resolve(true);
      } else {
        const checkInterval = setInterval(() => {
          if (window.__TAURI_INTERNALS__) {
            clearInterval(checkInterval);
            resolve(true);
          }
        }, 50);
        
        // 最多等待2秒
        setTimeout(() => {
          clearInterval(checkInterval);
          resolve(true);
        }, 2000);
      }
    });
  }
  
  // Windows 的 opener 自动拦截会影响第三方 WebView2 页面，只在应用界面处理外链。
  if (window.__TAURI_INTERNALS__ && /^Win/i.test(navigator.platform)) {
    const { openAppLink } = await import('./services/app/openAppLink');
    window.addEventListener('click', openAppLink);
    import.meta.hot?.dispose(() => window.removeEventListener('click', openAppLink));
  }

  // 初始化主题系统
  initGlobalTheme().then(() => {
    console.log('Theme system initialized');
  }).catch((error) => {
    console.error('Failed to initialize theme system:', error);
  });

  const stopWorkspaceEvents = installWorkspaceEventBuffer();
  const stopAgentRuntime = startAgentRuntime();
  window.addEventListener('beforeunload', stopAgentRuntime, { once: true });
  import.meta.hot?.dispose(() => { window.removeEventListener('beforeunload', stopAgentRuntime); stopAgentRuntime(); stopWorkspaceEvents(); });
  createApp(App).mount("#app");

  if (window.__TAURI_INTERNALS__) {
    void import('./services/cli/runtime').then(async ({ startCliRuntime }) => {
      const stop = await startCliRuntime()
      window.addEventListener('beforeunload', stop, { once: true })
      import.meta.hot?.dispose(() => { window.removeEventListener('beforeunload', stop); stop() })
    }).catch(error => {
      console.error('CLI 接口未能连接主界面', error)
    })
  }

  if (import.meta.env.DEV) {
    void import("./services/agent/cursorBridge")
      .then((mod) => mod.startCursorBridge())
      .catch(() => {})
  }
}

initApp();
