import { ctx } from "./ctx.js";
import { h, icon, iconButton, emptyState, card, copyText, toast } from "./kit.js";

function info() { return ctx.state.data.pageInfo; }

export default {
  id: "reader",
  label: "Reader",
  icon: "book",
  signature() { const page = info(); return page ? `${page.url}|${page.wordCount}` : "none"; },
  toolsSignature() { return "static"; },

  onEnter() {
    ctx.send({ type: "GET_READING_PROGRESS", url: ctx.state.tab?.url || info()?.url || "" })
      .then((response) => { ctx.state.readerProgress = response.progress; ctx.renderView({ keepScroll: true }); })
      .catch(() => undefined);
  },

  tools(root) {
    root.append(h("div", { class: "grow title" }, "Reader"),
      iconButton({ name: "refresh", label: "Refresh page snapshot", onClick: () => ctx.refreshPageSnapshot().then(() => toast("Snapshot refreshed")) }));
  },

  view(root) {
    const page = info();
    const state = ctx.state;
    if (!page) { root.append(emptyState({ iconName: "book", title: "Reader is not connected", text: "Enable this site to extract text from the current page." })); return; }
    const speech = "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;
    const actions = h("div", { class: "row-actions" },
      h("button", { type: "button", class: "btn primary sm", onClick: async () => {
        try {
          const result = await ctx.pageCommand("TOGGLE_READER_MODE", { enabled: !state.readerEnabled });
          state.readerEnabled = Boolean(result.enabled);
          ctx.renderView({ keepScroll: true });
        } catch (error) { toast(error.message, true); }
      } }, state.readerEnabled ? "Disable reading layout" : "Enable reading layout"),
      h("button", { type: "button", class: "btn sm", onClick: () => copyText(page.text || "", "Text copied") }, icon("copy", "sm"), "Copy"),
      h("button", { type: "button", class: "btn sm", disabled: !speech, onClick: () => {
        if (state.speaking) { speechSynthesis.cancel(); state.speaking = false; ctx.renderView({ keepScroll: true }); return; }
        const utterance = new SpeechSynthesisUtterance((page.text || "").slice(0, 15000));
        utterance.onend = () => { state.speaking = false; ctx.renderView({ keepScroll: true }); };
        utterance.onerror = () => { state.speaking = false; ctx.renderView({ keepScroll: true }); toast("Speech stopped by the browser.", true); };
        state.speaking = true;
        speechSynthesis.cancel();
        speechSynthesis.speak(utterance);
        ctx.renderView({ keepScroll: true });
      } }, icon("speaker", "sm"), state.speaking ? "Stop" : "Read aloud"),
      h("button", { type: "button", class: "btn sm", onClick: async () => {
        try {
          const position = await ctx.pageCommand("GET_SCROLL_PROGRESS");
          const response = await ctx.send({ type: "SAVE_READING_PROGRESS", url: state.tab?.url || page.url, title: page.title, progress: position.progress });
          state.readerProgress = response.progress;
          toast(`Position saved at ${Math.round(position.progress * 100)}%`);
          ctx.renderView({ keepScroll: true });
        } catch (error) { toast(error.message, true); }
      } }, "Save position"),
      state.readerProgress ? h("button", { type: "button", class: "btn sm", onClick: async () => {
        try { await ctx.pageCommand("SET_SCROLL_PROGRESS", { progress: state.readerProgress.progress }); toast("Position restored"); } catch (error) { toast(error.message, true); }
      } }, `Restore ${Math.round(state.readerProgress.progress * 100)}%`) : null);
    root.append(actions);
    root.append(card({ title: page.title || "Untitled page", count: `${page.wordCount || 0} words`, body: h("pre", { class: "code" }, page.text || "No readable main content was found.") }));
  }
};
