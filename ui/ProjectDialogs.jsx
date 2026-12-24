import React, { useState } from "react";
import { Modal } from "./shared";
import { MAX_PROJECT_NAME, environments } from "./projects.mjs";
import { contained } from "./Boundary";

// Form fields shared by the connection dialog and the organize dialog.
// They post as "project" and "environment".
export function ProjectFields({ projects, project = "", environment = "" }) {
  const [env, setEnv] = useState(environment);
  return (
    <div className="project-fields">
      <label>
        Project
        <select name="project" defaultValue={project}>
          <option value="">No project</option>
          {projects.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <div className="environment-field" role="group" aria-label="Environment">
        <span>Environment</span>
        <input type="hidden" name="environment" value={env} />
        <div className="connect-mode">
          {[{ id: "", label: "None" }, ...environments].map((item) => (
            <button
              key={item.id || "none"}
              type="button"
              aria-pressed={env === item.id}
              onClick={() => setEnv(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

function useSubmit(action, close) {
  const [error, setError] = useState("");
  function onSubmit(event) {
    event.preventDefault();
    try {
      action(new FormData(event.currentTarget));
      close();
    } catch (e) {
      setError(e.message ?? String(e));
    }
  }
  return { error, onSubmit, clear: () => setError("") };
}

function Footer({ close, label }) {
  return (
    <footer>
      <button type="button" onClick={close}>
        Cancel
      </button>
      <button type="submit" className="primary">
        {label}
      </button>
    </footer>
  );
}

function Problem({ error }) {
  return error ? (
    <p className="error" role="alert">
      {error}
    </p>
  ) : null;
}

// Names a new project, or renames one when `initial` is given.
export function ProjectName({ initial = "", moving, submit, close }) {
  const form = useSubmit((fields) => submit(fields.get("name")), close);
  return (
    <Modal
      title={initial ? "Rename project" : "New project"}
      close={close}
      initialFocus="input[name=name]"
    >
      <form
        className="project-dialog"
        onSubmit={form.onSubmit}
        onChange={form.clear}
      >
        <label>
          Project name
          <input
            name="name"
            defaultValue={initial}
            maxLength={MAX_PROJECT_NAME}
            placeholder="Fleetworks"
            autoComplete="off"
          />
        </label>
        {moving && <p className="project-note">{moving} moves into it.</p>}
        <Problem error={form.error} />
        <Footer close={close} label={initial ? "Rename" : "Create"} />
      </form>
    </Modal>
  );
}

// Moves one connection to a project and labels its environment.
export function Organize({ profile, projects, submit, close }) {
  const form = useSubmit(
    (fields) =>
      submit({
        project: fields.get("project"),
        environment: fields.get("environment"),
      }),
    close,
  );
  return (
    <Modal
      title="Project and environment"
      close={close}
      initialFocus="select[name=project]"
    >
      <form className="project-dialog" onSubmit={form.onSubmit}>
        <div className="destination">{profile.name}</div>
        <ProjectFields
          projects={projects}
          project={profile.project}
          environment={profile.environment}
        />
        <Problem error={form.error} />
        <Footer close={close} label="Save" />
      </form>
    </Modal>
  );
}

// The project dialogs App can open: { projectName, rename } or { organize }.
function ProjectModalsDialog({ dialog, close, state, profiles }) {
  if (dialog?.projectName)
    return (
      <ProjectName
        initial={dialog.rename}
        moving={profiles.find((p) => p.id === dialog.move)?.name}
        submit={(name) =>
          dialog.rename
            ? state.rename(dialog.rename, name)
            : state.create(name, dialog.move)
        }
        close={close}
      />
    );
  const profile =
    dialog?.organize && profiles.find((p) => p.id === dialog.organize);
  if (profile)
    return (
      <Organize
        profile={profile}
        projects={state.projects}
        submit={(fields) => state.organize(profile.id, fields)}
        close={close}
      />
    );
  return null;
}
export const ProjectModals = contained(ProjectModalsDialog, "dialog");
