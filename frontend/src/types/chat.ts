/** Which pipeline answered (from the backend's SSE `route` metadata). */
export type ChatRouteMode = "web" | "local" | "browser" | "image" | "direct" | "page" | "video";

export type ChatMessage = {
  id: string;
  text: string;
  role: "user" | "assistant";
  /** Live pipeline status while the reply is pending ("searching", "generating"…). */
  status?: string | null;
  /** Route chosen by the backend for this reply. */
  route?: ChatRouteMode | null;
  /** Where the message came from (typed or spoken). */
  source?: "text" | "voice";
  createdAt?: number;
};
