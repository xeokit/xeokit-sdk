const BigInt = window.BigInt;

const iota = n => {
    const ret = [ ];
    for (let i = 0; i < n; ++i)
        ret.push(i);
    return ret;
};

import { Component } from "../../viewer/scene/Component.js";
import { createProgramVariablesState } from "../../viewer/scene/webgl/WebGLRenderer.js";
import { math } from "../../viewer/scene/math/math.js";
import { Plugin } from "../../viewer/Plugin.js";
import { RenderFlags } from "../../viewer/scene/webgl/RenderFlags.js";

const tmpMat4 = math.mat4();
const vec3Zero = math.vec3([ 0, 0, 0 ]);
const zUp2yUp = math.rotationMat4v(-Math.PI/2, [ 1, 0, 0 ], math.identityMat4());

const makeFrustumAABBIntersectionTest = (function() {
    const tempVec4 = math.vec4();
    return function(PVMat) {
        const m = PVMat;

        const tempPlanes = iota(6).map(() => math.vec4());
        for (let i = 0; i < 3; ++i) {
            tempPlanes[i * 2 + 0][0] = m[ 3] + m[i];
            tempPlanes[i * 2 + 0][1] = m[ 7] + m[i + 4];
            tempPlanes[i * 2 + 0][2] = m[11] + m[i + 8];
            tempPlanes[i * 2 + 0][3] = m[15] + m[i + 12];

            tempPlanes[i * 2 + 1][0] = m[ 3] - m[i];
            tempPlanes[i * 2 + 1][1] = m[ 7] - m[i + 4];
            tempPlanes[i * 2 + 1][2] = m[11] - m[i + 8];
            tempPlanes[i * 2 + 1][3] = m[15] - m[i + 12];
        }

        tempPlanes.forEach(p => math.divVec4Scalar(p, math.lenVec3(p), p));

        return aabb => tempPlanes.every(p => {
            tempVec4[0] = aabb[(p[0] >= 0) ? 3 : 0];
            tempVec4[1] = aabb[(p[1] >= 0) ? 4 : 1];
            tempVec4[2] = aabb[(p[2] >= 0) ? 5 : 2];
            tempVec4[3] = 1;
            return math.dotVec4(p, tempVec4) >= 0;
        });
    };
})();

import { BrotliDecode } from "./brotli/decode.js";

const decodeMorton16Axis = (function() {
    const dealign24b = mortoncode => {
        // see https://stackoverflow.com/questions/45694690/how-i-can-remove-all-odds-bits-in-c

        // input alignment of desired bits
        // ..a..b..c..d..e..f..g..h..i..j..k..l..m..n..o..p
        let x = mortoncode;

        //  ..a..b..c..d..e..f..g..h..i..j..k..l..m..n..o..p    ..a..b..c..d..e..f..g..h..i..j..k..l..m..n..o..p
        //  ..a.....c.....e.....g.....i.....k.....m.....o...    .....b.....d.....f.....h.....j.....l.....n.....p
        //  ....a.....c.....e.....g.....i.....k.....m.....o.    .....b.....d.....f.....h.....j.....l.....n.....p
        x = ((x & 0b001000001000001000001000) >>  2) | ((x & 0b000001000001000001000001) >> 0);
        //  ....ab....cd....ef....gh....ij....kl....mn....op    ....ab....cd....ef....gh....ij....kl....mn....op
        //  ....ab..........ef..........ij..........mn......    ..........cd..........gh..........kl..........op
        //  ........ab..........ef..........ij..........mn..    ..........cd..........gh..........kl..........op
        x = ((x & 0b000011000000000011000000) >>  4) | ((x & 0b000000000011000000000011) >> 0);
        //  ........abcd........efgh........ijkl........mnop    ........abcd........efgh........ijkl........mnop
        //  ........abcd....................ijkl............    ....................efgh....................mnop
        //  ................abcd....................ijkl....    ....................efgh....................mnop
        x = ((x & 0b000000001111000000000000) >>  8) | ((x & 0b000000000000000000001111) >> 0);
        //  ................abcdefgh................ijklmnop    ................abcdefgh................ijklmnop
        //  ................abcdefgh........................    ........................................ijklmnop
        //  ................................abcdefgh........    ........................................ijklmnop
        x = ((x & 0b000000000000000000000000) >> 16) | ((x & 0b000000000000000011111111) >> 0);

        // sucessfully realigned!
        //................................abcdefghijklmnop

        return x;
    };
    return (mcLower, mcUpper, axisIndex) => dealign24b((mcLower & 0x00FFFFFF) >>> axisIndex) | (dealign24b(((mcLower >>> 24) | (mcUpper << 8)) >>> axisIndex) << 8);
})();

const createPotreeProgram = (programName, scene, isPick, appendFragmentOutputs) => {
    const gl = scene.canvas.gl;
    const programsBySectionPlanesStateHash = { };
    return {
        bindSetupReturnAttributes: (frameCtx, potree2WorldWoOrigin, rtcOrigin, pickId) => {
            const sectionPlanesStateHash = scene._sectionPlanesState.getHash();
            if (! programsBySectionPlanesStateHash[sectionPlanesStateHash]) {
                const programVariablesState = createProgramVariablesState();
                const programVariables = programVariablesState.programVariables;

                const createAttribute = programVariables.createAttribute;
                const attributes = {
                    position: createAttribute("ivec3", "position"),
                    rgb:      createAttribute("vec3", "rgb"),
                    intensity: createAttribute("float", "intensity"),
                    classification: createAttribute("uint", "classification")
                };

                const pickIdU    = programVariables.createUniform("vec4", "pickId");
                const projMatrix = programVariables.createUniform("mat4", "projMatrix");
                const VMMatrix   = programVariables.createUniform("mat4", "VMMatrix");
                const PVMMatrix  = programVariables.createUniform("mat4", "PVMMatrix");
                const nodeMatrix = programVariables.createUniform("mat4", "nodeMatrix");

                // const clippable       = programVariables.createUniform("bool",  "clippable");

                const pointSize = programVariables.createUniform("float", "pointSize");

                const clipPos = "clipPos";
                const worldPositionAttribute = "worldPositionAttribute";

                const [ program, errors ] = programVariablesState.buildProgram(
                    gl,
                    programName,
                    {
                        appendFragmentOutputs:          (src, getGammaOutputExpression) => appendFragmentOutputs(src, getGammaOutputExpression, programVariables, {
                            attributes:   attributes,
                            pickId:       { toString: () => `(${pickIdU} / 255.0)` },
                            viewPosition: { toString: () => `(${VMMatrix} * vec4(${attributes.position}, 1.0))` }
                        }),
                        clippableTest:                  () => "true",//clippable,
                        clipPos:                        clipPos,
                        discardPoints:                  true, // to recreate ```vec2 cxy = 2.0 * gl_PointCoord - 1.0; if (dot(cxy, cxy) > 1.0) { discard; }
                        getGammaFactor:                 scene.gammaOutput && (() => scene.gammaFactor),
                        getLogDepth:                    scene.logarithmicDepthBufferEnabled && (vFragDepth => vFragDepth),
                        getPointSize:                   () => (isPick ? "10.0 + " : "") + `clamp(${pointSize} / gl_Position.w, 1.0, 6.0)`, // recreates incPointSizeBy10 // pointsMaterial.{min,max}PerspectivePointSize
                        getVertexData:                  () => [ `vec4 ${clipPos} = ${PVMMatrix} * vec4(${attributes.position}, 1.0);` ],
                        projMatrix:                     projMatrix,
                        sectionPlanesState:             scene._sectionPlanesState,
                        testPerspectiveForGl_FragDepth: true,
                        usePickClipPos:                 isPick,
                        worldPositionAttribute:         { toString: () => `(${nodeMatrix} * vec4(${attributes.position}, 1.0))` }
                    });

                const pickIdVec  = new Uint8Array(4);
                const pickIdView = new DataView(pickIdVec.buffer);

                programsBySectionPlanesStateHash[sectionPlanesStateHash] = {
                    bindSetupReturnAttributes: (frameCtx, potree2WorldWoOrigin, rtcOrigin, pickId) => {
                        program.bind();
                        const projMat = frameCtx.viewParams.projMatrix;
                        projMatrix.setInputValue && projMatrix.setInputValue(projMat);
                        math.mulMat4(
                            frameCtx.viewParams.viewMatrix,
                            math.mulMat4(math.translationMat4v(rtcOrigin, math.identityMat4(tmpMat4)), potree2WorldWoOrigin, tmpMat4),
                            tmpMat4);
                        VMMatrix.setInputValue && VMMatrix.setInputValue(tmpMat4);
                        PVMMatrix.setInputValue(math.mulMat4(projMat, tmpMat4, tmpMat4));
                        nodeMatrix.setInputValue && nodeMatrix.setInputValue(potree2WorldWoOrigin);
                        // clippable.setInputValue(mesh.clippable);
                        pointSize.setInputValue(2 * frameCtx.nearPlaneHeight);

                        if (frameCtx.snapPickOrigin) {
                            frameCtx.snapPickOrigin[0] = rtcOrigin[0];
                            frameCtx.snapPickOrigin[1] = rtcOrigin[1];
                            frameCtx.snapPickOrigin[2] = rtcOrigin[2];
                        }

                        program.inputSetters.setUniforms(
                            frameCtx,
                            {
                                frameViewParams: frameCtx.viewParams,
                                mesh: {
                                    origin:      rtcOrigin,
                                    renderFlags: { sectionPlanesActivePerLayer: scene._sectionPlanesState.sectionPlanes.map(sectionPlane => sectionPlane.active) }
                                }
                            });

                        if (pickIdU.setInputValue) {
                            pickIdView.setUint32(0, pickId, true);
                            pickIdU.setInputValue(pickIdVec);
                        }

                        return attributes;
                    }
                };
            }

            return programsBySectionPlanesStateHash[sectionPlanesStateHash].bindSetupReturnAttributes(frameCtx, potree2WorldWoOrigin, rtcOrigin, pickId);
        }
    };
};

const gpuMemorySymbol = Symbol("gpuMemorySymbol");
const onChangeSymbol = Symbol("onChangeSymbol");
const setTreesVisibleSymbol = Symbol("setTreesVisibleSymbol");
const touchSymbol = Symbol("touchSymbol");
const v2filesSymbol = Symbol("v2filesSymbol");

/*
 * {@link Viewer} plugin that loads models from the Potree format.
 *
 * Example usage:
 *
 * ````javascript
 * const viewer = new Viewer({ canvasElement: window.document.getElementById("myCanvas") });
 *
 * const visibilityLimitManager = new PotreeLoaderPlugin.PointCloudVisibilityLimitManager();
 * visibilityLimitManager.pointCountLimit = 2_000_000;
 *
 * const loader = new PotreeLoaderPlugin(viewer, visibilityLimitManager.visibilityStrategy);
 *
 * const gpuMemoryManager = new PotreeLoaderPlugin.PointCountGpuMemoryManager(viewer.scene);
 * gpuMemoryManager.pointCountLimit = 2 * visibilityLimitManager.pointCountLimit; // should be higher than visibilityLimitManager.pointCountLimit
 *
 * const rgbMaterial = PotreeLoaderPlugin.Materials.createRGB(viewer.scene);
 *
 * const potreeModel = loader.load(
 *     new PotreeLoaderPlugin.V2Dir(
 *         <URL-TO-POTREE-MODEL-DIRECTORY>,
 *         gpuMemoryManager.gpuMemory));
 *
 * potreeModel.on("loaded", () => {
 *     potreeModel.material = rgbMaterial;
 *
 *     const aabb = potreeModel.aabb;
 *     const camera = viewer.camera;
 *     camera.look = math.getAABB3Center(aabb, math.vec3());
 *     camera.eye = math.addVec3(camera.look, math.mulVec3Scalar([1,1,1], math.getAABB3Diag(aabb) * 1.4 / Math.pow(3, .5), math.vec3()), math.vec3());
 *     camera.ortho.far = camera.perspective.far = 20000;
 *     camera.ortho.scale = math.getAABB3Diag(aabb);
 * });
 * ````
 */

class PotreeLoaderPlugin extends Plugin {

    /**
     * @constructor
     *
     * @param {Viewer} viewer The Viewer.
     * @param {Object} visibilityStrategy A visibilityStrategy instance.
     */
    constructor(viewer, visibilityStrategy) {
        super("PotreeLoaderPlugin", viewer, { });

        const scene = viewer.scene;
        const camera = viewer.camera;

        this._pickMeshProgram = createPotreeProgram("PotreePickMesh", scene, true, (src, getGammaOutputExpression, programVariables, inputs) => src.push(`${programVariables.createOutput("vec4", "outPickColor")} = ${programVariables.createVarying("vec4", "vPickId", () => inputs.pickId)};`));

        this._pickDepthProgram = createPotreeProgram("PotreePickMesh", scene, true, (src, getGammaOutputExpression, programVariables, inputs) => {
            const near = programVariables.createUniform("float", "near", (set, state) => set(state.frameViewParams.near));
            const far  = programVariables.createUniform("float", "far",  (set, state) => set(state.frameViewParams.far));
            const packFloatToRGBA = programVariables.createFragmentDefinition(
                "packFloatToRGBA",
                (name, src) => src.push(`
vec4 ${name}(const in float depth) {
  vec4 r = fract(depth * vec4(256. * 256. * 256., 256. * 256., 256., 1.));
  r.yzw -= r.xyz / 256.;
  return r;
}`));
            src.push(`${programVariables.createOutput("vec4", "outPackedDepth")} = ${packFloatToRGBA}(abs((${near} + ${programVariables.createVarying("vec3", "vViewPosition", () => `${inputs.viewPosition}.xyz`)}.z) / (${far} - ${near})));`);
        });

        this._rootNodes = [ ];

        let potreePrioritiesDirty = true;
        const setPotreePrioritiesDirty = () => { potreePrioritiesDirty = true; scene.glRedraw(); };
        camera.on("projMatrix", setPotreePrioritiesDirty);
        camera.on("viewMatrix", setPotreePrioritiesDirty);
        scene.canvas.on("boundary", () => setPotreePrioritiesDirty);
        this._setPotreePrioritiesDirty = setPotreePrioritiesDirty;

        visibilityStrategy[onChangeSymbol](setPotreePrioritiesDirty);

        this.ensureVisiblesUpdated = () => {
            if (potreePrioritiesDirty) {
                potreePrioritiesDirty = false;
                visibilityStrategy[setTreesVisibleSymbol](this._rootNodes, scene);
            }
        };
    }

    static PointCountGpuMemoryManager = class {
        constructor(scene) {
            let cacheLimit = 0;

            Object.defineProperty(this, "pointCountLimit", { get() { return cacheLimit; }, set(cnt) { cacheLimit = cnt; scene.glRedraw(); } });
            let first = { next: null }; // the least recently used item
            let last  = { prev: null }; // the most recently used item
            first.next = last;
            last.prev = first;
            const items = new Map(); // a list of all items in the lru list
            let loadedNumPoints = 0;

            this.gpuMemory = {
                [touchSymbol]: node => {
                    const item = items.get(node);
                    if (item) {
                        if (item.next !== last) {
                            item.prev.next = item.next;
                            item.next.prev = item.prev;

                            item.prev = last.prev;
                            item.next = last;
                            last.prev.next = item;
                            last.prev = item;
                        }
                    } else {
                        loadedNumPoints += node.numPoints;
                        const item = { node: node, prev: null, next: null };
                        items.set(node, item);

                        item.prev = last.prev;
                        item.next = last;
                        last.prev.next = item;
                        last.prev = item;
                    }

                    while (loadedNumPoints > cacheLimit) {
                        (function removeItemWithDescendants(item) {
                            item.prev.next = item.next;
                            item.next.prev = item.prev;

                            const node = item.node;
                            node.dispose();
                            items.delete(node);
                            loadedNumPoints -= node.numPoints;
                            node.children && node.children.forEach(child => { const childItem = items.get(child); childItem && removeItemWithDescendants(childItem); });
                        })(first.next);
                    }
                }
            };
        }
    };

    static PointCloudVisibilityLimitManager = class {
        constructor() {
            const changeHandlers = [ ];

            let pointCountLimit = 0;
            Object.defineProperty(this, "pointCountLimit", { get() { return pointCountLimit; }, set(v) { pointCountLimit = v; changeHandlers.forEach(cb => cb()); } });

            this.visibilityStrategy = {
                [onChangeSymbol]: cb => changeHandlers.push(cb),
                [setTreesVisibleSymbol]: (rootNodes, scene) => {
                const camera = scene.camera;
                const cameraSeesAABB = makeFrustumAABBIntersectionTest(math.mulMat4(camera.projMatrix, camera.viewMatrix, tmpMat4));

                (function setInvisible(nodes) {
                    nodes.forEach(node => { node.visible = false; node.children && setInvisible(node.children); });
                })(rootNodes);

                priorityQueue.clear();
                rootNodes.forEach(rootNode => priorityQueue.push(0, rootNode));

                let pointBudgetLeft = pointCountLimit;
                let pointNodesRenderedCnt = 0;

                while (! priorityQueue.isEmpty()) {
                    const node = priorityQueue.pop();

                    const numPoints = node.numPoints;
                    if ((numPoints <= pointBudgetLeft) && cameraSeesAABB(node.boundingBox.getAABB())) {
                        pointBudgetLeft -= numPoints;
                        if ((node.visible = node.getDrawable())) {
                            ++pointNodesRenderedCnt;

                            node.children && node.children.forEach(child => {
                                const addToQueue = priority => priorityQueue.push(priority, child);
                                const boundingBox = child.boundingBox.getAABB();
                                const radius = math.getAABB3Diag(boundingBox) / 2;
                                if (camera.projection === "ortho") {
                                    addToQueue(1 / radius);
                                } else {
                                    const ratio = radius / math.distVec3(camera.eye, math.getAABB3Center(boundingBox));
                                    const screenPixelRadius = ratio * 0.5 * scene.canvas.canvas.clientHeight / Math.tan(camera.project.fov * Math.PI / 360);
                                    if (screenPixelRadius >= 30) {
                                        addToQueue((ratio <= 1) ? (1 / screenPixelRadius) : 0);
                                    }
                                }
                            });
                        }
                    }
                }
                }
            };

            const priorityQueue = (function() {
                const content = [ ];
                return {
                    clear: () => content.length = 0,

                    isEmpty: () => content.length === 0,

                    push: function(priority, data) {
                        const element = { priority: priority, data: data };
                        // Add the new element to the end of the array.
                        content.push(element);
                        // Allow it to bubble up.
                        // When at 0, an element can not go up any further.
                        let n = content.length - 1;
                        while (n > 0) {
                            // Compute the parent element's index, and fetch it.
                            const parentN = Math.floor((n + 1) / 2) - 1;
                            const parent = content[parentN];
                            // If the parent has a lesser score, things are in order and we are done.
                            if (priority >= parent.priority)
                                break;

                            // Otherwise, swap the parent with the current element and continue.
                            content[parentN] = element;
                            content[n] = parent;
                            n = parentN;
                        }
                    },

                    pop: function() {
                        // Store the first element so we can return it later.
                        const result = content[0];
                        // Get the element at the end of the array.
                        const end = content.pop();
                        const endPrio = end.priority;
                        // If there are any elements left, put the end element at the start, and let it sink down.
                        if (content.length > 0) {
                            content[0] = end;
                            let n = 0;
                            // Look up the target element and its score.
                            const length = content.length;

                            while (true) {
                                // Compute the indices of the child elements.
                                const child2N = (n + 1) * 2, child1N = child2N - 1;
                                // This is used to store the new position of the element,
                                // if any.
                                let swap = null;
                                let currentMin = endPrio;
                                // If the first child exists (is inside the array) and the score is less than our element's, we need to swap.
                                if (child1N < length) {
                                    const c1Prio = content[child1N].priority;
                                    if (c1Prio < endPrio) {
                                        swap = child1N;
                                        currentMin = c1Prio;
                                    }
                                }
                                // Do the same checks for the other child.
                                if ((child2N < length) && (content[child2N].priority < currentMin))
                                    swap = child2N;

                                // No need to swap further, we are done.
                                if (swap === null) break;

                                // Otherwise, swap and continue.
                                content[n] = content[swap];
                                content[swap] = end;
                                n = swap;
                            }
                        }
                        return result.data;
                    }
                };
            })();
        }
    };

    static V2Files = class {
        constructor([ metaUrl, hierUrl, octrUrl ], gpuMemory) {
            this[v2filesSymbol] = [ metaUrl, hierUrl, octrUrl ];
            this[gpuMemorySymbol] = gpuMemory;
        }
    };

    static V2Dir = class extends PotreeLoaderPlugin.V2Files {
        constructor(v2dir, gpuMemory) {
            const dirUrl = filename => `${v2dir}/${filename}`;
            super([ dirUrl("metadata.json"), dirUrl("hierarchy.bin"), dirUrl("octree.bin") ], gpuMemory);
        }
    };

    load(data) {
        const [ metaUrl, hierUrl, octrUrl ] = data[v2filesSymbol];
        const gpuMemory = data[gpuMemorySymbol];

        const plugin = this;
        const scene = plugin.viewer.scene;
        const gl = scene.canvas.gl;

        class PotreeModel extends Component {
            get isDrawable() { return true; }
            constructor() {
                super(scene);
                this.renderFlags = new RenderFlags();
                this.rebuildRenderFlags = () => { };
            }
        }

        const potreeModel = new PotreeModel();

        const srcGet = (url, isJson, range, cb) => {
            let xhr = new XMLHttpRequest();
            xhr.onreadystatechange = function () {
                if (xhr.readyState === 4) {
                    if (((xhr.status >= 200) && (xhr.status < 300)) || (xhr.status === 304)) {
                        cb(xhr.response);
                    } else {
                        console.error("Request failed:", xhr.readyState, xhr.status, xhr.response);
                    }
                    xhr = null;
                }
            };
            xhr.open("GET", url, true);
            xhr.responseType = isJson ? "json" : "arraybuffer";
            range && xhr.setRequestHeader("Range", `bytes=${range[0]}-${range[0] + range[1] - BigInt(1)}`);
            xhr.send(null);
            return () => { if (xhr) { xhr.onreadystatechange = null; xhr.abort(); xhr = null; } };
        };

        srcGet(metaUrl, true, null, metadata => {
            const callWithChunk = (1
                                   ? (start, size, cb) => srcGet(hierUrl, false, [ start, size ], buffer => cb(new DataView(buffer)))
                                   : (function() {
                                       let buffer = null;
                                       const onLoads = [ ];
                                       let onLoad = (start, size, cb) => onLoads.push(() => onLoad(start, size, cb));
                                       srcGet(hierUrl, false, null, b => {
                                           buffer = b;
                                           onLoad = (start, size, cb) => cb(new DataView(buffer, Number(start), Number(size)));
                                           onLoads.forEach(l => l());
                                       });
                                       return (start, size, cb) => onLoad(start, size, cb);
                                   })());

            let availableLoadSlots = 4;

            const attributesLayout = (function() {
                return {
                    decodeDrawCall: (numPoints, buffer) => {
                        try {
                            const isBrotli = metadata.encoding === "BROTLI";
                            let srcBuffer = isBrotli ? BrotliDecode(new Int8Array(buffer)).buffer : buffer;
                            let view = new DataView(srcBuffer);

                            const attributeBuffers = { };
                            let attributeOffset = 0;
                            const bytesPerPoint = metadata.attributes.reduce((acc, a) => acc + a.size, 0);

                            metadata.attributes.forEach(attribute => {
                                const name = attribute.name;
                                const numElements = attribute.numElements;

                                const [ constructor, getter, glType ] = ({
                                    // TODO: 64bit should be handled differently, as *64Arrays cannot be used for real attribute values
                                    "float":  [ window.Float32Array,   o => view.getFloat32  (o, true), gl.FLOAT ],
                                    "double": [ window.Float64Array,   o => view.getFloat64  (o, true), gl.FLOAT ],
                                    "int8":   [ window.Int8Array,      o => view.getInt8     (o, true), gl.BYTE ],
                                    "uint8":  [ window.Uint8Array,     o => view.getUint8    (o, true), gl.UNSIGNED_BYTE ],
                                    "int16":  [ window.Int16Array,     o => view.getInt16    (o, true), gl.SHORT ],
                                    "uint16": [ window.Uint16Array,    o => view.getUint16   (o, true), gl.UNSIGNED_SHORT ],
                                    "int32":  [ window.Int32Array,     o => view.getInt32    (o, true), gl.INT ],
                                    "uint32": [ window.Uint32Array,    o => view.getUint32   (o, true), gl.UNSIGNED_INT ],
                                    "int64":  [ window.BigInt64Array,  o => view.getBigInt64 (o, true), gl.INT ],
                                    "uint64": [ window.BigUint64Array, o => view.getBigUint64(o, true), gl.UNSIGNED_INT ]
                                }[attribute.type]);

                                const data = new constructor(numPoints * numElements);
                                const point = new constructor(numElements);

                                const [ size, setData ] = ((isBrotli && (name === "position"))
                                                           ? [
                                                               16,
                                                               (src) => {
                                                                   const mc_0 = view.getUint32(src +  0, true);
                                                                   const mc_1 = view.getUint32(src +  4, true);
                                                                   const mc_2 = view.getUint32(src +  8, true);
                                                                   const mc_3 = view.getUint32(src + 12, true);
                                                                   for (let i = 0; i < numElements; ++i)
                                                                       point[i] = (decodeMorton16Axis(mc_0, mc_1, i) << 16) | decodeMorton16Axis(mc_2, mc_3, i);
                                                               }
                                                           ]
                                                           : ((isBrotli && (name === "rgb"))
                                                              ? [
                                                                  8,
                                                                  (src) => {
                                                                      const mc_0 = view.getUint32(src +  0, true);
                                                                      const mc_1 = view.getUint32(src +  4, true);
                                                                      for (let i = 0; i < numElements; ++i)
                                                                          point[i] = decodeMorton16Axis(mc_0, mc_1, i);
                                                                  }
                                                              ]
                                                              : [
                                                                  attribute.size,
                                                                  (src) => {
                                                                      for (let i = 0; i < numElements; ++i)
                                                                          point[i] = getter(src + i * attribute.elementSize);
                                                                  }
                                                              ]));

                                for (let j = 0; j < numPoints; j++) {
                                    setData(isBrotli ? (attributeOffset * numPoints + j * size) : (attributeOffset + j * bytesPerPoint));
                                    data.set(point, j * numElements);
                                }

                                attributeOffset += size;

                                const buffer = gl.createBuffer();
                                const target = gl.ARRAY_BUFFER;
                                const bindBuffer = () => gl.bindBuffer(target, buffer);
                                bindBuffer();
                                gl.bufferData(target, data, gl.STATIC_DRAW);
                                attributeBuffers[name] = {
                                    bindAtLocation: location => {
                                        bindBuffer();
                                        if ((name === "rgb") || (name === "intensity")) {
                                            gl.vertexAttribPointer(location, numElements, glType, true, 0, 0);
                                        } else {
                                            gl.vertexAttribIPointer(location, numElements, glType, 0, 0);
                                        }
                                    },
                                    dispose: () => gl.deleteBuffer(buffer)
                                };
                            });

                            view = null;
                            buffer = null;
                            return {
                                drawCall: attributes => {
                                    for (let name in attributes) {
                                        const setter = attributes[name].setInputValue;
                                        if (setter) {
                                            setter(attributeBuffers[name]);
                                        }
                                    }
                                    gl.drawArrays(gl.POINTS, 0, numPoints);
                                },
                                dispose: () => Object.values(attributeBuffers).forEach(a => a.dispose())
                            };
                        } catch(e) {
                            console.error(e);
                            return { drawCall: () => { }, dispose: () => { } };
                        }
                    }
                };
            })();

            const positionAttribute = metadata.attributes.find(a => a.name === "position");
            if (! positionAttribute) {
                throw new Error(`Potree model missing the "position" attribute.`);
            }
            const pMin = positionAttribute.min;
            if (! pMin) {
                throw new Error(`Potree model missing the "position.min" attribute property.`);
            }
            const pMax = positionAttribute.max;
            if (! pMax) {
                throw new Error(`Potree model missing the "position.max" attribute property.`);
            }

            const rootNode = (function makePotreeNode(name, potreeBB) {
                const potreeNode = {
                    boundingBox: (function() {
                        const baseBB = math.AABB3(iota(3).map(i => Math.max(pMin[i], potreeBB.min[i])).concat(iota(3).map(i => Math.min(pMax[i], potreeBB.max[i]))));
                        const offsBB = math.AABB3();
                        const tmpOBB = math.OBB3();
                        let dirty = true;
                        return {
                            setDirty: () => dirty = true,
                            getAABB: () => {
                                if (dirty) {
                                    dirty = false;
                                    math.AABB3ToOBB3(baseBB, tmpOBB);
                                    math.transformOBB3(bbTransform, tmpOBB, tmpOBB);
                                    math.OBB3ToAABB3(tmpOBB, offsBB);
                                }
                                return offsBB;
                            }
                        };
                    })(),
                    potreeBB:       potreeBB,
                    name:           name,
                    numPoints:      0,
                    setChunkRange:  (start, size) => {
                        potreeNode.getDrawable = () => {
                            if (availableLoadSlots > 0) {
                                potreeNode.getDrawable = () => false;
                                --availableLoadSlots;
                                callWithChunk(start, size, view => {
                                    ++availableLoadSlots;
                                    const bytesPerNode = 22;
                                    const numNodes = view.byteLength / bytesPerNode;
                                    const nodes = new Array(numNodes);
                                    nodes[0] = potreeNode;
                                    let nodePos = 1;

                                    for (let i = 0; i < numNodes; ++i) {
                                        const nodeOffset = i * bytesPerNode;
                                        const type       = view.getUint8(nodeOffset + 0);
                                        const childMask  = view.getUint8(nodeOffset + 1);
                                        const numPoints  = view.getUint32(nodeOffset + 2, true);
                                        const byteOffset = view.getBigInt64(nodeOffset + 6, true);
                                        const byteSize   = view.getBigInt64(nodeOffset + 14, true);

                                        const node = nodes[i];

                                        if (type === 2) {
                                            node.setChunkRange(byteOffset, byteSize);
                                        } else {
                                            // workaround for issue #1125
                                            // some inner nodes erroneously report >0 points even though have 0 points
                                            // however, they still report a byteSize of 0, so based on that we now set node.numPoints to 0
                                            if (byteSize === BigInt(0)) {
                                                node.getDrawable = () => false;
                                            } else {
                                                node.numPoints = numPoints;
                                                (function setupLoadable() {
                                                    node.dispose = () => { };
                                                    let getDrawable = () => {
                                                        const cancel = srcGet(octrUrl, false, [ byteOffset, byteSize ], buffer => {
                                                            const drawCall = attributesLayout.decodeDrawCall(numPoints, buffer);
                                                            node.dispose = () => {
                                                                drawCall.dispose();
                                                                setupLoadable();
                                                            };
                                                            getDrawable = () => drawCall.drawCall;

                                                            plugin._setPotreePrioritiesDirty();
                                                        });
                                                        node.dispose = () => { cancel(); setupLoadable(); };
                                                        getDrawable = () => false;
                                                        return false;
                                                    };
                                                    node.getDrawable = () => {
                                                        gpuMemory[touchSymbol](node);
                                                        return getDrawable();
                                                    };
                                                })();
                                            }

                                            if (node === potreeNode) {
                                                node.getDrawable();
                                            }
                                            const bb = node.potreeBB;
                                            const halfSize = math.mulVec3Scalar(math.subVec3(bb.max, bb.min, math.vec3()), .5, math.vec3());
                                            for (let childIndex = 0; childIndex < 8; childIndex++){
                                                if (childMask & (1 << childIndex)) {
                                                    const childBB = { min: [ ...bb.min ], max: [ ...bb.max ] };
                                                    if (childIndex & 0b0100) {
                                                        childBB.min[0] += halfSize[0];
                                                    } else {
                                                        childBB.max[0] -= halfSize[0];
                                                    }
                                                    if (childIndex & 0b0010) {
                                                        childBB.min[1] += halfSize[1];
                                                    } else {
                                                        childBB.max[1] -= halfSize[1];
                                                    }
                                                    if (childIndex & 0b0001) {
                                                        childBB.min[2] += halfSize[2];
                                                    } else {
                                                        childBB.max[2] -= halfSize[2];
                                                    }

                                                    const child = makePotreeNode(`${node.name}${childIndex}`, childBB);
                                                    (node.children ||= [ ]).push(child);
                                                    nodes[nodePos] = child;
                                                    nodePos++;
                                                }
                                            }
                                        }
                                    }
                                    view = null;
                                    nodes.length = 0;
                                });
                            }
                            return false;
                        };
                    }
                };
                return potreeNode;
            })("r", metadata.boundingBox);
            rootNode.setChunkRange(BigInt(0), BigInt(metadata.hierarchy.firstChunkSize));
            plugin._rootNodes.push(rootNode);

            potreeModel.visible = true;
            potreeModel.pickable = true;

            potreeModel.renderFlags.colorOpaque = true;

            const rtcOrigin = math.vec3();
            const potree2WorldWoOrigin = math.mat4();
            let xeoTransformDirty = true;
            const xeoTransform = math.mulMat4(
                math.translationMat4v(math.transformPoint3(zUp2yUp, metadata.offset, math.vec3()), math.identityMat4(math.mat4())),
                math.scalingMat4v([ metadata.scale[0], metadata.scale[2], metadata.scale[1] ], math.identityMat4(math.mat4())),
                math.mat4());

            const invInitTransform = math.mulMat4(math.inverseMat4(xeoTransform, math.mat4()), zUp2yUp, math.mat4());
            const bbTransform = math.mat4();
            math.mulMat4(xeoTransform, invInitTransform, bbTransform);

            const pickId = scene._renderer.getPickID(potreeModel);

            const potreeDrawer = getProgram => frameCtx => {
                plugin.ensureVisiblesUpdated();

                const program = getProgram();
                if (program) {
                    if (xeoTransformDirty) {
                        xeoTransformDirty = false;
                        for (let i = 0; i < 3; ++i)
                            rtcOrigin[i] = xeoTransform[12 + i];
                        math.mulMat4(math.setMat4Translation(xeoTransform, vec3Zero, potree2WorldWoOrigin), zUp2yUp, potree2WorldWoOrigin);
                    }
                    const attributes = program.bindSetupReturnAttributes(frameCtx, potree2WorldWoOrigin, rtcOrigin, pickId);
                    (function drawVisible(node) {
                        const drawCall = node.visible && node.getDrawable();
                        if (drawCall) {
                            drawCall(attributes);
                            node.children && node.children.forEach(drawVisible);
                        }
                    })(rootNode);
                }
            };

            let curMat = null;
            Object.defineProperty(potreeModel, "material", { get() { return curMat; }, set(mat) { curMat = mat; scene.glRedraw(); } });
            potreeModel.drawColorOpaque = potreeDrawer(() => curMat);

            potreeModel.canPickWorldPos = () => true;
            potreeModel.drawPickMesh    = potreeDrawer(() => plugin._pickMeshProgram);
            potreeModel.drawPickDepths  = potreeDrawer(() => plugin._pickDepthProgram);
            potreeModel.drawPickNormals = () => { };

            Object.defineProperty(potreeModel, "aabb", { get() { return rootNode.boundingBox.getAABB(); } });

            Object.defineProperty(potreeModel, "matrix", {
                get() {
                    return xeoTransform;
                },
                set(value) {
                    xeoTransform.set(value);
                    xeoTransformDirty = true;

                    math.mulMat4(xeoTransform, invInitTransform, bbTransform);
                    (function setBBdirty(node) {
                        node.boundingBox.setDirty();
                        node.children && node.children.forEach(setBBdirty);
                    })(rootNode);

                    plugin._setPotreePrioritiesDirty();
                }
            });

            potreeModel.fire("loaded");
        });

        return potreeModel;
    }
}

PotreeLoaderPlugin.Materials = {
    createRGB: scene => createPotreeProgram("PotreeSurfaceRGB", scene, false, (src, getGammaOutputExpression, programVariables, inputs) => src.push(`${programVariables.createOutput("vec4", "outColor")} = vec4(${(getGammaOutputExpression || (v => v))(programVariables.createVarying("vec3", "vColor", () => inputs.attributes.rgb))}, 1.0);`)),
    createIntensity: scene => createPotreeProgram("PotreeSurfaceIntensity", scene, false, (src, getGammaOutputExpression, programVariables, inputs) => src.push(`${programVariables.createOutput("vec4", "outColor")} = vec4(${(getGammaOutputExpression || (v => v))(programVariables.createVarying("vec3", "vColor", () => `vec3(${inputs.attributes.intensity})`))}, 1.0);`)),
    createClassification: scene => createPotreeProgram("PotreeSurfaceClassification", scene, false, (src, getGammaOutputExpression, programVariables, inputs) => {
        const getUniqueColor = programVariables.createVertexDefinition("getUniqueColor", (name, src) => src.push(`
vec3 ${name}(uint id) {
    uint hash = (id * 2654435761u) + 0x016639E6u;
    hash = (hash ^ (hash >> 16u)) * 2246822519u;
    hash = (hash ^ (hash >> 13u)) * 3266489917u;
    hash = hash ^ (hash >> 16u);
    return vec3(
        float((hash >>  0) & 255u) / 255.0,
        float((hash >>  8) & 255u) / 255.0,
        float((hash >> 16) & 255u) / 255.0);
}`));
        src.push(`${programVariables.createOutput("vec4", "outColor")} = vec4(${(getGammaOutputExpression || (v => v))(programVariables.createVarying("vec3", "vColor", () => `${getUniqueColor}(${inputs.attributes.classification})`))}, 1.0);`);
    })
};

export { PotreeLoaderPlugin };
