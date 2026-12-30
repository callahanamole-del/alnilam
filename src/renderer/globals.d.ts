interface Window {
  connection: import('../shared/connection-api').ConnectionAPI;
}

interface RendererElements {
  server: HTMLInputElement;
  username: HTMLInputElement;
  password: HTMLInputElement;
  'trust-certificate': HTMLInputElement;
  fields: HTMLFieldSetElement;
  connect: HTMLButtonElement;
  database: HTMLSelectElement;
  'read-schema': HTMLButtonElement;
  'save-schema': HTMLButtonElement;
  'compare-schema': HTMLButtonElement;
  disconnect: HTMLButtonElement;
}
