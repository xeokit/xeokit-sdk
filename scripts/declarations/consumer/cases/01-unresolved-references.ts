// Iteration 1: type names that the JSDoc uses without an import.
// In gen-types/ before the fix, these names did not resolve, and the user got "any".
import { Viewer, Mesh, ReadableGeometry, PhongMaterial, buildBoxGeometry, KTX2TextureTranscoder, AnnotationsPlugin, CameraMemento } from "@xeokit/xeokit-sdk";

const viewer = new Viewer({ canvasId: "myCanvas" });

const mesh = new Mesh(viewer.scene, {
    geometry: new ReadableGeometry(viewer.scene, buildBoxGeometry({})),
    material: new PhongMaterial(viewer.scene, { diffuse: [1, 0, 0] }),
});

// Component.scene and Component.viewer, inherited by every component.
const scene = mesh.scene;
//    ^?
const owner = mesh.viewer;
//    ^?
// @ts-expect-error The scene is typed, so a misspelled member is an error.
mesh.scene.cammera;

// Annotation.plugin
const annotations = new AnnotationsPlugin(viewer, {});
const annotation = annotations.createAnnotation({ id: "a1", worldPos: [0, 0, 0] });
const plugin = annotation.plugin;
//    ^?

// CameraMemento.saveCamera(scene) takes a Scene.
const memento = new CameraMemento();
memento.saveCamera(viewer.scene);
// @ts-expect-error A number is not a Scene.
memento.saveCamera(42);

// KTX2TextureTranscoder takes one configuration object.
const transcoder = new KTX2TextureTranscoder({ viewer, transcoderPath: "/basis/" });
