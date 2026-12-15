import * as dotenv from "dotenv";
import * as admin from "firebase-admin";
dotenv.config();
admin.initializeApp();

/*
 * A function that starts cold loads this file, and with it every other
 * function's code. Admin › Meesho is used at a packing table, a scan at a
 * time, so it loads only its own. Deploys (no FUNCTION_TARGET) see them all.
 */
// eslint-disable-next-line @typescript-eslint/no-require-imports
module.exports = process.env.FUNCTION_TARGET === "meeshoDesk" ? require("./meesho") : require("./all");
