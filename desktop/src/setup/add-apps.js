"use strict";

const DESIGN = [
  "Add apps is not built yet.",
  "An app such as HRMS is added from its official image or Git repository, never from an unsigned mirror.",
  "The channel manifest gains an apps list with the same digest pin used for ERPNext.",
  "SafeKeepBooks backs up first, pulls only a digest in that list (or shows the latest-upstream warning),",
  "and runs bench get-app against the official URL inside the rootfs.",
  "A failed install restores the previous apps.txt and the backup. The books stay on the old app set.",
].join(" ");

function addApp() {
  const error = new Error(DESIGN);
  error.code = "NOT_IMPLEMENTED";
  return Promise.reject(error);
}

module.exports = { addApp, DESIGN };
