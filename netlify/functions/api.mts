import type { Config } from "@netlify/functions";
import { handleApi } from "../../src/api.js";

export default async (req: Request): Promise<Response> => handleApi(req);

export const config: Config = { path: "/api/*" };
