import { render } from "@solidjs/web";
import { App } from "./components/App";
import { installPwaUpdateHooks } from "./domain/webVersion";
import { syncDocumentLang, t } from "./i18n/locale";
import { trackPressOrigin } from "./motion/origin";
import { bindPressFeedback } from "./motion/press";
import { installSpringTokens } from "./motion/spring";
import { createAppStore } from "./stores/appStore";
import "./styles.css";

syncDocumentLang();
installSpringTokens(document.documentElement);
const stopPressOrigin = trackPressOrigin();
const stopPressFeedback = bindPressFeedback();

const root = document.getElementById("root");
if (!root) throw new Error(t("Tailii の描画先がありません。", "Tailii mount root element was not found."));

const reviewDemo = import.meta.env.DEV && location.hash === "#review-demo";
const demoStorage = reviewDemo ? new Map([["tailii.web.demo.v1", "true"]]) : undefined;
const store = createAppStore(demoStorage && {
  storage: {
    getItem: key => demoStorage.get(key) ?? null,
    setItem: (key, value) => { demoStorage.set(key, value); },
  },
  createSocket: () => { throw new Error(t("確認カードのデモはホストへ接続できません。", "Review card demo cannot connect to a host.")); },
});
const dispose = render(() => <App store={store} />, root);
const stopPwaUpdateHooks = installPwaUpdateHooks((serverVersion, serverBuildId) => {
  store.observeWebBuild(serverVersion, serverBuildId);
});
store.start();

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    stopPwaUpdateHooks();
    dispose();
    store.dispose();
    stopPressOrigin();
    stopPressFeedback();
  });
}
