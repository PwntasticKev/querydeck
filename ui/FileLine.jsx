import React, { useState } from "react";
import { FolderOpen } from "lucide-react";
import { Icon } from "./shared";

const pickerLabels = { ca: "Choose certificate", sshKey: "Choose private key" };

export function FileLine({
  name,
  label,
  placeholder,
  initial,
  pick,
  onError,
  clear,
}) {
  const [value, set] = useState(initial ?? "");
  async function browse() {
    clear();
    try {
      const { data } = await pick("pick");
      if (data) set(data);
    } catch (e) {
      onError(e.message);
    }
  }
  return (
    <div>
      <label htmlFor={"connect-" + name}>{label}</label>
      <div className="file-line">
        <input
          id={"connect-" + name}
          required={name === "path"}
          name={name}
          value={value}
          onChange={(e) => set(e.target.value)}
          placeholder={placeholder}
        />
        <Icon
          label={pickerLabels[name] ?? "Choose file"}
          glyph={FolderOpen}
          onClick={browse}
        />
      </div>
    </div>
  );
}
