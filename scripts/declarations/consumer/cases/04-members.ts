// Iteration 4: members that types/ declares and gen-types/ did not.
// Most of them do not exist at runtime (see accepted.json). These lines use the ones that do.
import { Viewer, SplineCurve, buildPolylineGeometryFromCurve, ReadableGeometry } from "@xeokit/xeokit-sdk";

const viewer = new Viewer({ canvasId: "myCanvas" });

// Entity.model: the SceneModel that contains an object.
const entity = viewer.scene.objects["myObject"];
const modelId = entity.model.id;
//    ^?

// buildPolylineGeometryFromCurve takes a Curve.
const curve = new SplineCurve(viewer.scene, { points: [[0, 0, 0], [1, 1, 1], [2, 0, 0]] });
const geometry = new ReadableGeometry(viewer.scene, buildPolylineGeometryFromCurve({ curve, divisions: 10 }));
// @ts-expect-error A number is not a Curve.
buildPolylineGeometryFromCurve({ curve: 42, divisions: 10 });

// A member that types/ declares and the runtime does not have: TickEvent.sceneID.
// The code fires sceneId. types/ accepts the wrong name, gen-types/ rejects it.
viewer.scene.on("tick", (e) => {
    const id = e.sceneId;
});

// Geometry builders return a geometry configuration, for ReadableGeometry or VBOGeometry.
import { VBOGeometry, buildBoxGeometry } from "@xeokit/xeokit-sdk";
const box = buildBoxGeometry({ xSize: 1, ySize: 1, zSize: 1 });
//    ^?
const positions = box.positions;
//    ^?
new VBOGeometry(viewer.scene, box);
new ReadableGeometry(viewer.scene, box);
