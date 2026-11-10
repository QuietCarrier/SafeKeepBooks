"use strict";

/**
 * Move to a new ERPNext digest: back up first, pull the pinned image,
 * swap it in, migrate, and put the previous tree back if migrate fails.
 */
async function updateErpnext({ currentDigest, targetDigest, backup, pull, swapIn, migrate, rollback }) {
  if (!targetDigest) throw new Error("An update needs a target digest");
  if (currentDigest === targetDigest) return { action: "none", digest: currentDigest };
  await backup();
  await pull();
  let swapped = false;
  try {
    await swapIn();
    swapped = true;
    await migrate();
    return { action: "updated", digest: targetDigest };
  } catch (err) {
    if (swapped) {
      await rollback();
      err.rolledBack = true;
    }
    throw err;
  }
}

module.exports = { updateErpnext };
