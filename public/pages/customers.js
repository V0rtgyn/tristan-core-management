import { h } from "../assets/ui.js";

// Stub — akan diisi oleh agen.
export default async function render(el) {
  el.replaceChildren(
    h("div", { class: "card" }, h("div", { class: "empty" }, "Halaman customers sedang dibangun.")),
  );
}
