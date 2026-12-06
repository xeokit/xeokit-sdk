// Iteration 3: the value that an on() callback gets.
// In gen-types/ before the fix, every on() took (event: string, callback: Function), so a callback parameter was "any".
import { Viewer, XKTLoaderPlugin, AnnotationsPlugin, DistanceMeasurementsPlugin, TreeViewPlugin, StoreyViewsPlugin } from "@xeokit/xeokit-sdk";

const viewer = new Viewer({ canvasId: "myCanvas" });

viewer.scene.on("tick", (e) => {
    const dt: number = e.deltaTime;
});
viewer.scene.on("modelLoaded", (modelId) => { modelId; });
//                                                ^?
viewer.scene.on("objectVisibility", (entity) => { entity.id; });
//                                                ^?
viewer.cameraControl.on("picked", (pickResult) => { pickResult.entity; });
//                                                  ^?
viewer.cameraControl.on("hoverOut", (e) => { e.entity; });
//                                           ^?
viewer.scene.input.on("keydown", (keyCode) => { keyCode; });
//                                               ^?

const model = new XKTLoaderPlugin(viewer).load({ id: "m", src: "m.xkt" });
model.on("loaded", (loaded) => { loaded; });
//                               ^?

const annotations = new AnnotationsPlugin(viewer, {});
annotations.on("markerClicked", (annotation) => { annotation.id; });
//                                                ^?

const distances = new DistanceMeasurementsPlugin(viewer, {});
distances.on("measurementEnd", (m) => { m.length; });
//                                      ^?
distances.on("mouseOver", (e) => { e.measurement; });
//                                 ^?

const treeView = new TreeViewPlugin(viewer, { containerElement: document.body });
treeView.on("nodeTitleClicked", (e) => { e.treeViewNode; });
//                                       ^?

const storeys = new StoreyViewsPlugin(viewer, {});
storeys.on("storeys", (map) => { map; });
//                               ^?

// The subscription handle is a string.
const sub: string = viewer.scene.on("tick", () => {});

// @ts-expect-error The tick value is not a string.
viewer.scene.on("tick", (e: string) => {});

// The runtime accepts any event name, for example an event that the application fires itself.
viewer.scene.on("myAppEvent", (value) => { value; });
//                                         ^?
