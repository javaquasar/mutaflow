// The default theme, with the changes the accessibility checks (e2e/site.spec.mjs) need.
import { onMounted } from "vue";
import DefaultTheme from "vitepress/theme";
import "./accessible.css";

export default {
  extends: DefaultTheme,
  setup() {
    onMounted(() => {
      // The search button reads "Search Ctrl K" but is named "Search": voice
      // control users who say what they see miss it (WCAG 2.5.3, label in name).
      // Where its text shows, it is named by that text; on a narrow screen it
      // shows only the icon, and keeps the name "Search".
      const rename = () => {
        for (const button of document.querySelectorAll(".DocSearch-Button")) {
          const placeholder = button.querySelector(".DocSearch-Button-Placeholder");
          const textShows = placeholder && getComputedStyle(placeholder).display !== "none";
          if (textShows && button.hasAttribute("aria-label")) button.removeAttribute("aria-label");
          if (!textShows && button.getAttribute("aria-label") !== "Search") button.setAttribute("aria-label", "Search");
        }
      };
      rename();
      new MutationObserver(rename).observe(document.body, { childList: true, subtree: true });
      addEventListener("resize", rename);
    });
  },
};
