// The main areas of the window, each contained on its own.
import { contained } from "./Boundary";
import { Editor as SqlEditor } from "./Editor";
import { Grid as Results } from "./Grid";
import { Sidebar as Connections } from "./Sidebar";
import { WorkspaceTabs as TabBar } from "./WorkspaceTabs";
import { Modal } from "./shared";
import { TextMenu as FieldMenu } from "./TextMenu";

export const Sidebar = contained(Connections, "sidebar");
export const WorkspaceTabs = contained(TabBar, "tabs");
export const Editor = contained(SqlEditor, "editor");
export const Grid = contained(Results, "results");
export const Message = contained(Modal, "dialog");
export const TextMenu = contained(FieldMenu, "dialog");
