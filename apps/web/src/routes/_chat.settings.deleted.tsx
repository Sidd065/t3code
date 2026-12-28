import { createFileRoute } from "@tanstack/react-router";
import { RecentlyDeletedPage } from "../fork/RecentlyDeletedPage";

export const Route = createFileRoute("/_chat/settings/deleted")({ component: RecentlyDeletedPage });
