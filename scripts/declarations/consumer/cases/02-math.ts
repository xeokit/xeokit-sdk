// Iteration 2: the math object.
// In gen-types/ before the fix, "math" was "any": no member was declared and no call was checked.
import { math } from "@xeokit/xeokit-sdk";

const v = math.vec3([1, 2, 3]);
//    ^?
const sum = math.addVec3(v, [1, 1, 1]);
//    ^?
const len = math.lenVec3(sum);
//    ^?
const center = math.getAABB3Center([0, 0, 0, 1, 1, 1]);
//    ^?
const id = math.globalizeObjectId("model", "object");
//    ^?
const deg = 90 * math.DEGTORAD;

// @ts-expect-error A string is not a vector.
math.addVec3("1,2,3", v);

// @ts-expect-error A misspelled function name is an error.
math.addVec33(v, v);

// buildEdgeIndices is added with Object.assign, and neither tree declares it.
// @ts-expect-error Not declared in types/ and not in gen-types/.
math.buildEdgeIndices([], [], null, 10);
