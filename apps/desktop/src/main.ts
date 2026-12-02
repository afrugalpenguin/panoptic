import { mount } from "svelte";
import App from "./app/App.svelte";
import "./app/app.css";
import { trackInputModality } from "./app/focus";
import { getStartupInfo } from "./startup";
import { applyTextSize, rememberedTextSize } from "./text-size";

const info = await getStartupInfo();
if (info.benchMode === "ui") {
  location.replace("/bench.html?auto=1");
} else {
  trackInputModality();
  // Before anything is drawn, so nothing is seen to change size.
  await applyTextSize(rememberedTextSize());
  mount(App, { target: document.body, props: { info } });
}
