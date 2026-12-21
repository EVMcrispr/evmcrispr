// Operator-selected Vite entry point. The build contains no credentials.
let selected;
export default async function localAdapter() {
  if (
    window.top !== window ||
    !["127.0.0.1", "localhost"].includes(location.hostname)
  )
    throw Error("Open the operator terminal on loopback");
  selected ??= chooseSession().catch((error) => {
    selected = undefined;
    throw error;
  });
  return selected;
}

function chooseSession() {
  return new Promise((resolve, reject) => {
    const dialog = document.createElement("dialog");
    dialog.setAttribute("aria-label", "Open local Frames session");
    dialog.style.cssText =
      "max-width:min(28rem,90vw);border:1px solid #8886;border-radius:12px;padding:24px;color:CanvasText;background:Canvas;font:16px/1.5 system-ui";
    const title = document.createElement("strong");
    title.textContent = "Open local Frames session";
    const note = document.createElement("p");
    note.textContent =
      "Choose operator.json from your local session directory. This tab will use it until reload. You review each payment separately.";
    const field = document.createElement("input");
    field.type = "file";
    field.accept = ".json";
    field.setAttribute("aria-label", "Operator file");
    field.style.maxWidth = "100%";
    const buttons = document.createElement("div");
    buttons.style.cssText =
      "display:flex;justify-content:end;gap:12px;margin-top:24px";
    const cancel = document.createElement("button");
    const connect = document.createElement("button");
    for (const button of [cancel, connect]) {
      button.style.cssText =
        "background:ButtonFace;color:ButtonText;padding:6px 16px;border:1px solid #8888;border-radius:6px;cursor:pointer";
      buttons.append(button);
    }
    cancel.textContent = "Cancel";
    connect.textContent = "Connect";
    connect.disabled = true;
    field.onchange = () => {
      connect.disabled = !field.files?.length;
    };
    cancel.onclick = () => dialog.close();
    connect.onclick = () => dialog.close("connect");
    dialog.onclose = async () => {
      const file = field.files?.[0];
      dialog.remove();
      try {
        if (dialog.returnValue !== "connect" || !file || file.size > 4096)
          throw Error();
        const value = JSON.parse(await file.text());
        if (
          value.config?.format !== "native-local" ||
          typeof value.token !== "string"
        )
          throw Error();
        resolve({ config: value.config, token: value.token });
      } catch {
        reject(Error("Local session file unavailable"));
      }
    };
    dialog.append(title, note, field, buttons);
    document.body.append(dialog);
    dialog.showModal();
  });
}
