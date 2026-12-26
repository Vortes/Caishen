import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { ComposeInvitation } from "~/components/partner-invite/compose";
import { SurfaceProvider } from "~/components/ui/surface";

type Send = React.ComponentProps<typeof ComposeInvitation>["onSend"];

function compose(onSend: Send) {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  render(
    <SurfaceProvider container={document.body}>
      <ComposeInvitation from="Sam" onCancel={vi.fn()} onSend={onSend} />
    </SurfaceProvider>,
  );
  return userEvent.setup();
}

test("without WebGL the sender can still choose paper, sign and send", async () => {
  const send = vi.fn<Send>().mockResolvedValue(undefined);
  const user = compose(send);
  await user.click(screen.getByRole("radio", { name: "Plum" }));
  expect(screen.getByRole("img", { name: "Plum washi" })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Turn over to sign" }));
  await user.keyboard("{Enter}");
  await user.click(screen.getByRole("button", { name: "Send invitation" }));
  const invitation = send.mock.calls[0]![0];
  expect(invitation.washi).toBe("plum");
  expect(invitation.signature[0]!.points.length).toBeGreaterThan(1);
});

async function drawing(send: Send) {
  const user = compose(send);
  await user.click(screen.getByRole("button", { name: "Turn over to sign" }));
  const pad = screen.getByRole("button", { name: /Your signature/ });
  // jsdom has no pointer capture or SVG coordinate transforms.
  pad.setPointerCapture = vi.fn();
  Object.assign(screen.getByRole("img"), {
    getScreenCTM: () => ({ inverse: () => ({}) }),
  });
  vi.stubGlobal(
    "DOMPoint",
    class {
      constructor(
        readonly x: number,
        readonly y: number,
      ) {}
      matrixTransform() {
        return this;
      }
    },
  );
  return { user, pad };
}

test("a second touch and an undone stroke leave the first signature stroke intact", async () => {
  const send = vi.fn<Send>().mockResolvedValue(undefined);
  const { user, pad } = await drawing(send);
  fireEvent.pointerDown(pad, { pointerId: 1, clientX: 420 });
  fireEvent.pointerDown(pad, { pointerId: 2, clientX: 450 });
  fireEvent.pointerUp(pad, { pointerId: 2 });
  fireEvent.pointerMove(pad, { pointerId: 1, clientX: 435 });
  fireEvent.pointerUp(pad, { pointerId: 1 });
  fireEvent.pointerDown(pad, { pointerId: 3, clientX: 500 });
  await user.click(screen.getByRole("button", { name: "Undo" }));
  fireEvent.pointerMove(pad, { pointerId: 3, clientX: 505 });
  fireEvent.pointerUp(pad, { pointerId: 3 });
  await user.click(screen.getByRole("button", { name: "Send invitation" }));
  expect(send.mock.calls[0]![0].signature).toMatchObject([
    { points: [{ x: -180 }, { x: -165 }] },
  ]);
});

test("the signature stays fixed while sending and accepts changes again after failure", async () => {
  let reject!: (error: Error) => void;
  const send = vi
    .fn<Send>()
    .mockResolvedValue(undefined)
    .mockImplementationOnce(
      () =>
        new Promise<void>((_, fail) => {
          reject = fail;
        }),
    );
  const { user, pad } = await drawing(send);
  fireEvent.pointerDown(pad, { pointerId: 1, clientX: 420 });
  const submit = screen.getByRole("button", { name: "Send invitation" });
  await user.click(submit);
  fireEvent.keyDown(pad, { key: "Enter" });
  fireEvent.pointerDown(pad, { pointerId: 2, clientX: 470 });
  fireEvent.pointerUp(pad, { pointerId: 2 });

  await act(async () => reject(new Error("Try again")));
  expect(screen.getByRole("alert").textContent).toBe("Try again");
  fireEvent.pointerMove(pad, { pointerId: 1, clientX: 430 });
  fireEvent.pointerDown(pad, { pointerId: 3, clientX: 480 });
  fireEvent.pointerUp(pad, { pointerId: 3 });
  await user.click(submit);
  expect(send.mock.calls[1]![0].signature).toMatchObject([
    { points: [{ x: -180 }] },
    { points: [{ x: -120 }] },
  ]);
});
