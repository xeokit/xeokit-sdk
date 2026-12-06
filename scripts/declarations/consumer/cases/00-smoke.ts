// Basic use of the SDK: create a viewer, load a model, read the scene.
import { Viewer, XKTLoaderPlugin } from "@xeokit/xeokit-sdk";

const viewer = new Viewer({ canvasId: "myCanvas", transparent: true });
viewer.camera.eye = [-3.9, 2.5, 17.2];

const xktLoader = new XKTLoaderPlugin(viewer);
const model = xktLoader.load({ id: "myModel", src: "model.xkt", edges: true });
//    ^?
const ids = viewer.scene.objectIds;
//    ^?
const objects = viewer.scene.objects;
//    ^?
