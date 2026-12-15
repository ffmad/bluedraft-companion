import { parentPort } from "node:worker_threads";
import { runDoctor } from "./doctor.mjs";

parentPort.postMessage(runDoctor());
