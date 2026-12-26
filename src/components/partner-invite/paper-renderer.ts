import { PerspectiveCamera, WebGLRenderer } from "three";
import { CAMERA_DISTANCE, type View } from "./geometry";

export function createPaperRenderer() {
  // At twice the CSS pixels or more, edges are fine without multisampling,
  // which would cost four samples a pixel over the whole stage.
  const renderer = new WebGLRenderer({
    antialias: window.devicePixelRatio < 2,
    alpha: true,
  });
  renderer.setClearColor(0x000000, 0);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  const camera = new PerspectiveCamera(30, 1, 200, 60000);

  // Match the SVG viewBox on the z = 0 plane, with SVG's y axis flipped.
  const fit = (width: number, height: number, view: View) => {
    renderer.setSize(width, height);
    const x = view.x + view.width / 2;
    const y = -(view.y + view.height / 2);
    camera.aspect = width / height;
    camera.fov =
      (2 * Math.atan(view.height / 2 / CAMERA_DISTANCE) * 180) / Math.PI;
    camera.position.set(x, y, CAMERA_DISTANCE);
    camera.lookAt(x, y, 0);
    camera.updateProjectionMatrix();
  };
  return { renderer, camera, fit };
}
