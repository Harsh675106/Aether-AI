import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "@/App";
import { installAuthFetch } from "@/services/auth";
import { resetLocalDataIfOutdated } from "@/services/localData";
import "@/styles/globals.css";

resetLocalDataIfOutdated();
installAuthFetch();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
