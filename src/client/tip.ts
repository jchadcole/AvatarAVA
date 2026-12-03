/**
 * A small "?" next to a setting's name that shows a plain-language description
 * of what the setting controls and what changing it does. It opens on hover
 * and on keyboard focus (Tab to it), and Escape closes it; screen readers read
 * the description as the button's description.
 */

let next = 0;

export function infoTip(text: string, name = "this setting"): HTMLElement {
  const wrap = document.createElement("span");
  wrap.className = "tip";
  const id = `tip-${++next}`;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "tip-button";
  button.textContent = "?";
  button.setAttribute("aria-label", `About ${name}`);
  button.setAttribute("aria-describedby", id);
  const bubble = document.createElement("span");
  bubble.className = "tip-text";
  bubble.id = id;
  bubble.setAttribute("role", "tooltip");
  bubble.textContent = text;
  // A click (or tap on a touch screen) pins it open; Escape or a second click closes it.
  button.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    wrap.classList.toggle("open");
  });
  button.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      wrap.classList.remove("open");
      wrap.classList.add("closed");
      button.addEventListener("blur", () => wrap.classList.remove("closed"), { once: true });
    }
  });
  button.addEventListener("blur", () => wrap.classList.remove("open"));
  // Open toward whichever side has room.
  const place = () => wrap.classList.toggle("end", button.getBoundingClientRect().left + 360 > window.innerWidth);
  wrap.addEventListener("pointerenter", place);
  button.addEventListener("focus", place);
  wrap.append(button, bubble);
  return wrap;
}
