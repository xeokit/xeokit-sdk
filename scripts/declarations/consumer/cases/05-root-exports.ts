// Iteration 5: names that types/ exports from the package root.
// The runtime barrels export them since the cherry-pick of feat/runtime-exports (commit ce624671a),
// so gen-types/ exports them too. Before that commit, each import below was an error.
import { Scene, Entity, MetaModel, CameraControl } from "@xeokit/xeokit-sdk";
import type { TickEvent, CubeTextureConfiguration } from "@xeokit/xeokit-sdk";

function onTick(scene: Scene, e: TickEvent): number {
    return e.deltaTime;
}
function isModel(entity: Entity): boolean {
    return entity.isModel;
}
const metaModelId = (m: MetaModel) => m.id;
const control = (c: CameraControl) => c.navMode;
