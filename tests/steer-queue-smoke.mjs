// Hold a real native tool open, observe both queues and prove recall prevents delivery.
import { offlineCase } from "./lib/omp-suite.mjs";
import { sessionCases } from "./lib/omp-session-cases.mjs";

await offlineCase("queue", sessionCases.queue);
