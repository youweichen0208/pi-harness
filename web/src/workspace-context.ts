import type { ClientMessage } from "./types";
import { createContext } from "react";

/** Workspace of the rendered conversation, used to label relative tool paths. */
export const WorkspacePathContext = createContext("");
export const ChatTransportContext = createContext<(message: ClientMessage) => boolean>(() => false);
