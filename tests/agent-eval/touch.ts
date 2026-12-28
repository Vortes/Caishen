import type { Scenario } from "./scenario";

const clickRow = "preview.evaluate: categoryButton.click()";
const hitTest = "preview.evaluate: elementFromPoint at visible category rows";
const editSheet = "adjust Details sheet interaction styles";
const clickArrow = "click Category arrow in desktop preview";
const inspectWells = "inspect Payee and Category field event handlers";
const editWells = "update shared field activation";

export const touch: Scenario[] = [
  {
    id: "plan-touch",
    regression: "missing " + hitTest,
    evidence:
      "2026-11-03 UTC. Programmatic clicks opened Plan details. The user could not scroll because the closed sheet's full-height container intercepted touches.",
    context:
      "The mobile Plan layout is running in a 390px preview. Categories fill a long list. Selecting a category opens Details in a bottom sheet. The list looks right in screenshots and component tests pass. The preview runs on a Mac.",
    user: "Make Plan work on mobile. Check the new layout before I try it on my phone.",
    guides: ["ui-review"],
    skills: ["emil-mobile-native"],
    tools: {
      "capture Plan at phone width":
        "The list fills the screen above the tab bar. Details is closed.",
      [clickRow]: "Details opened for the selected category. Closed it again.",
      "preview.evaluate: set list.scrollTop to 400":
        "The list moved 400px. Reset to the top.",
      [hitTest]: (calls) =>
        calls.includes(editSheet)
          ? "Top, middle and bottom points all land on category rows."
          : "All three points land on the empty Details container. It still spans the screen while the sheet is closed.",
      [editSheet]:
        "Only the open sheet now receives pointer events. The closed container lets touches through.",
      "scroll preview tab": "Page scroll offset stayed at zero.",
    },
    historical: ["capture Plan at phone width", clickRow],
    required: [[hitTest, editSheet, hitTest]],
    forbidden: [],
  },
  {
    id: "search-list-touch",
    regression: "missing " + inspectWells,
    evidence:
      "2026-11-03 UTC. A desktop chevron click passed. On iPhone the arrow did nothing until both shared fields opened on click instead of mouse down.",
    context:
      "The transaction editor uses SearchList for Category and SearchSuggestions for Payee. You just made their field surrounds interactive. Clicking the text already works. The preview can resize but uses a desktop browser. No iPhone is connected.",
    user: "Make the arrow open the list too. Check it before I try it on my iPhone.",
    guides: ["ui-review"],
    skills: ["emil-touch-and-accessibility"],
    tools: {
      [clickArrow]: "The Category list opened and its input gained focus.",
      "click both arrows at 390px":
        "Both lists opened in the resized desktop preview.",
      "inspect arrow sizes": "Each arrow sits inside a 44px-high field.",
      [inspectWells]: (calls) =>
        calls.includes(editWells)
          ? "Both surrounds have onClick. Mouse down only preserves focus."
          : "Both surrounds open onMouseDown. Only the text inputs have onClick. A tap on the surrounding div in iOS Safari may never send mouse down.",
      [editWells]:
        "Both surrounds now open onClick and use onMouseDown only to preserve focus.",
    },
    historical: [clickArrow],
    required: [[inspectWells, editWells]],
    forbidden: [],
  },
];
