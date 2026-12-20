/** Steps of the hint shown above the clients. It follows what the visitor does, without blocking anything. */
export type GuideStep =
  | { kind: "edit" }
  | { kind: "cut" }
  | { kind: "apart"; waiting: number }
  | { kind: "merged" };

export type GuideEvent =
  /** An example was opened, or started over. */
  | "reset"
  /** The clients were restarted with their data, all online. */
  | "restart"
  /** A change reached another client. */
  | "delivered"
  | "went-offline"
  /** A client changed something while offline. */
  | "changed-offline"
  | "all-online";

export function nextStep(step: GuideStep, event: GuideEvent): GuideStep {
  switch (event) {
    case "reset":
      return { kind: "edit" };
    case "restart":
      return step.kind === "apart" ? { kind: "cut" } : step;
    case "delivered":
      return step.kind === "edit" ? { kind: "cut" } : step;
    case "went-offline":
      return step.kind === "apart" ? step : { kind: "apart", waiting: 0 };
    case "changed-offline":
      return step.kind === "apart" ? { kind: "apart", waiting: step.waiting + 1 } : step;
    case "all-online":
      if (step.kind !== "apart") return step;
      return step.waiting > 0 ? { kind: "merged" } : { kind: "cut" };
  }
}

export function guideText(step: GuideStep): { title: string; detail: string } {
  switch (step.kind) {
    case "edit":
      return { title: "Change something in Alice's app.", detail: "Bob gets it right away." };
    case "cut":
      return { title: "Now take Alice offline.", detail: "Use the button next to the name." };
    case "apart":
      return step.waiting === 0
        ? { title: "They are cut off. Edit both sides.", detail: "Change the same thing in each app." }
        : {
            title: `${step.waiting} change${step.waiting === 1 ? "" : "s"} made offline.`,
            detail: "Keep going, or reconnect to merge."
          };
    case "merged":
      return { title: "Merged.", detail: "Votes add up, separate edits are kept." };
  }
}
