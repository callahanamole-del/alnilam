// Shared renderer helpers. Load this file before each page's script.
function $<K extends keyof RendererElements>(id: K): RendererElements[K];
function $(id: string): HTMLElement;
function $(id: string): HTMLElement {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing element: ${id}`);
  return element;
}

function setStatus(message: string, error = false) {
  $('status').textContent = message;
  $('status').classList.toggle('error', error);
}

function setOptions(select: HTMLSelectElement, options: string[]) {
  select.replaceChildren();
  for (const optionValue of options) {
    const option = document.createElement('option');
    option.value = optionValue;
    option.textContent = optionValue;
    select.append(option);
  }
}