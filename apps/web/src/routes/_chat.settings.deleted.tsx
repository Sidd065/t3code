import { createFileRoute } from "@tanstack/react-router";
import { DeletedThreadsPage } from "../fork/DeletedThreadsPage";

export const Route = createFileRoute("/_chat/settings/deleted")({ component: DeletedThreadsPage });
