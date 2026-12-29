import React, { useContext, useState } from "react";
import {
  Palette,
  CircleUserRound,
  SquareTerminal,
  Keyboard,
  UserRound,
  Cat,
  Bot,
  Database,
  Orbit,
  Check,
  Info,
  Plug,
} from "lucide-react";
import { Modal } from "./shared";
import { Preferences, mod, shortcut } from "./Preferences";
import {
  accents,
  commands,
  defaults,
  editorDefaults,
  chord,
  validKey,
} from "./preferences.mjs";
import { Preview } from "./Editor";
import { Diagnostics } from "./Diagnostics";
import { contained } from "./Boundary";
import { windows } from "./engines.mjs";

const sections = {
  Appearance: Palette,
  "Your profile": CircleUserRound,
  "SQL editor": SquareTerminal,
  Connections: Plug,
  Shortcuts: Keyboard,
  About: Info,
};
const icons = {
  Initials: null,
  Person: UserRound,
  Cat,
  Robot: Bot,
  Database,
  Orbit,
};
export function Avatar({ style, size = 26 }) {
  const { name, avatar } = useContext(Preferences);
  const Icon = Object.hasOwn(icons, style ?? avatar)
    ? icons[style ?? avatar]
    : null;
  const initials = name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => Array.from(word)[0])
    .join("")
    .toUpperCase();
  return (
    <span
      className="avatar"
      title={name || "Your profile"}
      style={{ width: size, height: size, fontSize: size * 0.39 }}
    >
      {Icon ? <Icon size={size * 0.59} /> : initials || "Q"}
    </span>
  );
}
function Profile({ change }) {
  const { name, avatar } = useContext(Preferences);
  return (
    <>
      <div className="identity">
        <Avatar size={62} />
        <label>
          Display name
          <input
            maxLength={48}
            placeholder="Your name"
            value={name}
            onChange={(e) => change({ name: e.target.value })}
          />
        </label>
      </div>
      <h3>Profile icon</h3>
      <div className="choices">
        {Object.keys(icons).map((style) => (
          <button
            key={style}
            aria-pressed={style === avatar}
            onClick={() => change({ avatar: style })}
          >
            <Avatar style={style} size={38} />
            {style}
          </button>
        ))}
      </div>
      <p>Only shown on this device. Your database logins stay the same.</p>
    </>
  );
}
function Font({ value, update, mono = false }) {
  const fonts = mono
    ? [
        "Consolas",
        "Cascadia Mono",
        "Menlo",
        "Monaco",
        "Courier New",
        "JetBrains Mono",
        "Fira Code",
      ]
    : ["Segoe UI", "Helvetica Neue", "Arial", "Verdana", "Georgia", "Inter"];
  return (
    <label>
      {mono ? "Editor font" : "Interface font"}
      <input
        list="fonts"
        placeholder="System default"
        maxLength={80}
        value={value}
        onChange={(e) => update(e.target.value)}
      />
      <datalist id="fonts">
        {fonts.map((font) => (
          <option key={font}>{font}</option>
        ))}
      </datalist>
    </label>
  );
}
function Select({ label, value, items, update }) {
  return (
    <label>
      {label}
      <select value={value} onChange={(e) => update(e.target.value)}>
        {items.map((item) => (
          <option key={item}>{item}</option>
        ))}
      </select>
    </label>
  );
}
function Appearance({ change }) {
  const { theme, accent, font, zoom } = useContext(Preferences);
  return (
    <>
      <h3>Theme</h3>
      <div className="choices themes">
        {Object.entries({
          light: "Light",
          dark: "Dark",
          dimmed: "Dark dimmed",
          system: "System",
        }).map(([key, label]) => (
          <button
            key={key}
            aria-pressed={theme === key}
            onClick={() => change({ theme: key })}
          >
            <span className={"swatch sample-" + key}>
              <i />
              <i />
              <i />
            </span>
            {label}
          </button>
        ))}
      </div>
      <h3>Accent color</h3>
      <div className="colors">
        {Object.entries(accents).map(([key, color]) => (
          <button
            key={key}
            title={key}
            aria-label={key}
            aria-pressed={accent === key}
            style={{ backgroundColor: color || "#4155c7" }}
            onClick={() => change({ accent: key })}
          >
            {accent === key && <Check size={16} />}
          </button>
        ))}
      </div>
      <div className="pair">
        <Font value={font} update={(font) => change({ font })} />
        <Select
          label="Interface zoom"
          value={zoom + "%"}
          items={[80, 90, 100, 110, 120, 130, 140].map((n) => n + "%")}
          update={(v) => change({ zoom: parseInt(v) })}
        />
      </div>
      <p>
        Choose an installed font or type its name. Clear the field to use the
        system font.
      </p>
    </>
  );
}
function EditorSettings({ change }) {
  const { editor } = useContext(Preferences);
  const set = (patch) => change({ editor: { ...editor, ...patch } });
  return (
    <div className="editor-settings">
      <div>
        <Select
          label="Editor theme"
          value={editor.palette}
          items={["Auto", "Paper", "Midnight", "Forest"]}
          update={(palette) => set({ palette })}
        />
        <Font mono value={editor.font} update={(font) => set({ font })} />
        <div className="pair">
          <Select
            label="Font size"
            value={editor.size + " px"}
            items={Array.from({ length: 23 }, (_, i) => i + 10 + " px")}
            update={(v) => set({ size: parseInt(v) })}
          />
          <Select
            label="Line height"
            value={editor.leading}
            items={[1.2, 1.4, 1.5, 1.6, 1.65, 1.8, 2, 2.2]}
            update={(v) => set({ leading: Number(v) })}
          />
        </div>
        {Object.entries({
          numbers: "Line numbers",
          minimap: "Minimap",
          wrap: "Word wrap",
          folding: "Fold controls",
        }).map(([key, label]) => (
          <label className="toggle" key={key}>
            {label}
            <input
              type="checkbox"
              checked={editor[key]}
              onChange={(e) => set({ [key]: e.target.checked })}
            />
          </label>
        ))}
        <Select
          label="Active line highlight"
          value={editor.highlight}
          items={["Line", "Gutter", "Both", "Off"]}
          update={(highlight) => set({ highlight })}
        />
        <Select
          label="Keyword case on format"
          value={editor.keywordCase}
          items={["lower", "upper", "preserve"]}
          update={(keywordCase) => set({ keywordCase })}
        />
        <button
          className="reset"
          onClick={() => change({ editor: editorDefaults })}
        >
          Reset editor settings
        </button>
      </div>
      <div className="sql-preview">
        <Preview options={editor} />
      </div>
    </div>
  );
}
function Connections({ change }) {
  const { autoConnect } = useContext(Preferences);
  return (
    <>
      <label className="toggle">
        Keep connections open
        <input
          type="checkbox"
          checked={autoConnect}
          onChange={(e) => change({ autoConnect: e.target.checked })}
        />
      </label>
      <p>
        Connects to every saved database when QueryDeck opens, and again after
        sleep, a network change or a server timeout. QueryDeck never runs a
        change twice. Disconnect closes one until you open it or restart.
      </p>
      <p>
        Saved passwords are kept in{" "}
        {windows ? "Windows Credential Manager" : "your Mac’s Keychain"}. To
        remove one, edit the connection and turn off Save password.
      </p>
    </>
  );
}
function Shortcuts({ change }) {
  const { keys } = useContext(Preferences);
  const [record, set] = useState(null);
  const [error, warn] = useState("");
  function bind(id, key) {
    const conflict =
      key &&
      Object.keys(keys).find((other) => other !== id && keys[other] === key);
    if (conflict)
      return warn(
        "Already assigned to " +
          commands[conflict][0] +
          ". Clear that shortcut first.",
      );
    change({ keys: { ...keys, [id]: key } });
    set(null);
    warn("");
  }
  function capture(e, id) {
    if (record !== id || e.key === "Tab") return;
    e.preventDefault();
    if (e.key === "Escape") {
      set(null);
      warn("");
      return;
    }
    if (["Meta", "Control", "Shift", "Alt"].includes(e.key) || e.repeat) return;
    const key = chord(e);
    if (!validKey(key))
      return warn(
        "Unavailable shortcut. Try " + mod + " + Shift and a letter.",
      );
    bind(id, key);
  }
  return (
    <>
      <p>
        Select a shortcut and press a new combination with {mod}. Escape
        cancels. {mod} + 1–9 switches tabs.
      </p>
      <div className="binding-error" role="status">
        {error}
      </div>
      {Object.entries(commands).map(([id, [label]]) => (
        <div key={id} className="binding">
          <span>{label}</span>
          <button
            aria-label={"Shortcut for " + label}
            aria-pressed={record === id}
            onClick={(e) => {
              e.currentTarget.focus();
              set(id);
              warn("");
            }}
            onBlur={() => set(null)}
            onKeyDown={(e) => capture(e, id)}
          >
            {record === id ? "Press keys…" : shortcut(keys[id]) || "Unassigned"}
          </button>
          <button
            disabled={keys[id] === defaults[id]}
            onClick={() => bind(id, defaults[id])}
          >
            Reset
          </button>
          <button disabled={!keys[id]} onClick={() => bind(id, "")}>
            Clear
          </button>
        </div>
      ))}
      <button
        className="reset"
        onClick={() => {
          change({ keys: defaults });
          warn("");
        }}
      >
        Reset all shortcuts
      </button>
    </>
  );
}
function SettingsDialog({ initial, change, close, engine }) {
  const [page, set] = useState(initial);
  const Panel = {
    Appearance,
    "Your profile": Profile,
    "SQL editor": EditorSettings,
    Connections,
    Shortcuts,
    About: Diagnostics,
  }[page];
  return (
    <Modal title="Settings" close={close}>
      <div className="preferences">
        <nav aria-label="Settings">
          {Object.entries(sections).map(([name, Icon]) => (
            <button
              key={name}
              aria-current={name === page ? "page" : undefined}
              onClick={() => set(name)}
            >
              <Icon size={16} />
              {name}
            </button>
          ))}
        </nav>
        <section key={page}>
          <h2>{page}</h2>
          <Panel change={change} engine={engine} />
        </section>
      </div>
    </Modal>
  );
}
export default contained(SettingsDialog, "dialog");
