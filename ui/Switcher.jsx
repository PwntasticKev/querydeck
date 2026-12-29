import React, { useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, Plus, Check } from "lucide-react";
import { statusLabel } from "./keepConnected.mjs";
import { address, locationFor } from "./navigation.mjs";
import { EngineLogo } from "./Brand";
import { ConnectionTags } from "./ConnectionTags";
export function Switcher({
  profiles,
  profile,
  lastTitle,
  add,
  choose,
  linking,
}) {
  const [shown, set] = useState(false);
  const box = useRef(null);
  useLayoutEffect(() => {
    if (!shown) return;
    const outside = (e) => {
      if (!box.current?.contains(e.target)) set(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [shown]);
  return (
    <div
      className="switcher"
      ref={box}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          set(false);
          box.current.firstElementChild.focus();
        }
      }}
    >
      <button
        className="connection"
        aria-label="Choose connection"
        title={[profile.name, address(profile), profile.scope]
          .filter(Boolean)
          .join(" · ")}
        aria-expanded={shown}
        onClick={() => set(!shown)}
      >
        <EngineLogo name={profile.provider ?? profile.engine} size={17} />
        <span className="connection-text">
          <span>{profile.name}</span>
          <small>
            {profile.tables
              ? locationFor(profile)
              : statusLabel(profile, linking.includes(profile.id))}
          </small>
        </span>
        <ConnectionTags profile={profile} />
        <ChevronDown size={14} />
      </button>
      {shown && (
        <div className="chooser">
          <small>Switch connection</small>
          {profiles.map((p) => (
            <button
              key={p.id}
              onClick={() => {
                set(false);
                choose(p);
                box.current.firstElementChild.focus();
              }}
            >
              <EngineLogo name={p.provider ?? p.engine} />
              <span>
                {p.name}
                <small>
                  {p.engine} · {address(p)}
                </small>
                <small>
                  {!p.tables
                    ? statusLabel(p, linking.includes(p.id))
                    : (lastTitle(p.id) ?? "New query")}
                  {p.tables && p.scope ? " · " + p.scope : ""}
                </small>
              </span>
              {p.id === profile.id && <Check size={15} />}
            </button>
          ))}
          <button
            onClick={() => {
              set(false);
              add();
            }}
          >
            <Plus size={16} />
            New connection
          </button>
        </div>
      )}
    </div>
  );
}
