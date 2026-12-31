// Safari on the iPhone makes the text of a page larger once its frame was wider than the screen, as 「电脑宽度」 lays it out,
// and leaves it so in the narrow frame after (KI-219). The page's own rule on it comes first: `:where` has no weight. In
// no element, which the page or a mark's place could count.

export function keepTextSize(): void {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(':where(html){-webkit-text-size-adjust:100%}');
  document.adoptedStyleSheets.push(sheet);
}
