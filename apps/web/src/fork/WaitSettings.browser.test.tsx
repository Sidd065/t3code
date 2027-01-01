import "~/index.css";
import { ForkWaits } from "@t3tools/contracts/fork/settings";
import * as Schema from "effect/Schema";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../test/render";
import { WaitSettingsForm } from "./WaitSettings";

const decodeWaits = Schema.decodeSync(ForkWaits);
const change = vi.fn(async () => true);

function form(waits: Partial<ForkWaits>, supportsAction = true) {
  return (
    <WaitSettingsForm
      waits={decodeWaits(waits)}
      supportsAction={supportsAction}
      changeSettings={change}
    />
  );
}
function settings(waits: Partial<ForkWaits>, supportsAction = true) {
  change.mockClear();
  return render(form(waits, supportsAction));
}
const action = () => page.getByRole("combobox", { name: "Permission timeout action" });
const duration = () => page.getByRole("combobox", { name: "Permission requests" });
const choose = (name: string) => page.getByRole("option", { name, exact: true }).click();

describe("Permission requests", () => {
  it("waits indefinitely until a timer is enabled and saves the displayed action with it", async () => {
    await using _screen = await settings({});
    await expect.element(duration()).toHaveTextContent("Never");
    await expect.element(action()).toHaveTextContent("Approve");
    expect(change).not.toHaveBeenCalled();
    await duration().click();
    await choose("After");
    expect(change).toHaveBeenCalledExactlyOnceWith({
      waits: { permissionRequest: 10, permissionAction: "approve" },
    });
  });

  it("shows Never when another device disables the timer after a local change", async () => {
    await using screen = await settings({});
    await duration().click();
    await choose("After");
    await screen.rerender(form({ permissionRequest: 10, permissionAction: "approve" }));
    await expect.element(duration()).toHaveTextContent("After");
    await screen.rerender(form({ permissionRequest: null, permissionAction: "approve" }));
    expect(duration().element()).toHaveTextContent("Never");
    expect(change).toHaveBeenCalledTimes(1);
  });

  it("keeps an existing timer on Reject until the owner chooses Approve", async () => {
    await using _screen = await settings({ permissionRequest: 5 });
    await expect.element(action()).toHaveTextContent("Reject");
    await action().click();
    await choose("Approve");
    expect(change).toHaveBeenCalledExactlyOnceWith({ waits: { permissionAction: "approve" } });
  });

  it("can change approval back to rejection without changing the delay", async () => {
    await using _screen = await settings({ permissionRequest: 30, permissionAction: "approve" });
    await expect.element(action()).toHaveTextContent("Approve");
    await action().click();
    await choose("Reject");
    expect(change).toHaveBeenCalledExactlyOnceWith({ waits: { permissionAction: "reject" } });
  });

  it("does not offer automatic approval when a connected server only supports rejection", async () => {
    await using _screen = await settings({}, false);
    await expect.element(action()).not.toBeInTheDocument();
    await expect.element(page.getByText(/Older servers reject timed requests/)).toBeVisible();
    await duration().click();
    await choose("At once");
    expect(change).toHaveBeenCalledExactlyOnceWith({ waits: { permissionRequest: 0 } });
  });

  it("blocks a conflicting timer edit while saving the decision", async () => {
    const saving = Promise.withResolvers<boolean>();
    change.mockReturnValueOnce(saving.promise);
    await using _screen = await settings({ permissionRequest: 15, permissionAction: "approve" });
    await action().click();
    await choose("Reject");
    expect(duration().element().closest("[inert]")).not.toBeNull();
    saving.resolve(true);
    await expect.poll(() => duration().element().closest("[inert]")).toBeNull();
  });

  it("explains mixed server behavior and makes timer changes consistent", async () => {
    await using _screen = await settings(
      { permissionRequest: 5, permissionAction: "approve" },
      false,
    );
    await expect
      .element(page.getByText(/Updated servers approve and older servers reject/))
      .toBeVisible();
    await duration().click();
    await choose("At once");
    expect(change).toHaveBeenCalledExactlyOnceWith({
      waits: { permissionRequest: 0, permissionAction: "reject" },
    });
  });
});
