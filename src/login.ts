#!/usr/bin/env node
// One-time setup: opens the dedicated Chrome profile on Flow so the user can sign in by hand.
import { getFlowPage, PROFILE_DIR, showForSignIn } from "./chrome.js";

const page = await getFlowPage();
await showForSignIn(page);
console.log(`Chrome is open on ${page.url()}`);
console.log(`Profile: ${PROFILE_DIR}`);
console.log("Sign in to Google in that window, then open or create a Flow project. The session is kept for next time, and the window goes down to the taskbar by itself the next time Flow is used.");
process.exit(0);
