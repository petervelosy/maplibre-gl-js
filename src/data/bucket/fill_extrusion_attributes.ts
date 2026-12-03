import {createLayout, type StructArrayLayout, type StructArrayMember} from '../../util/struct_array.ts';

const layout: StructArrayLayout = createLayout([
    {name: 'a_pos',          components: 2, type: 'Int16'},
    {name: 'a_normal_ed',    components: 4, type: 'Int16'},
    // x: a roof vertex's rise above the walls' top, in centimetres (0 on walls and flat tops): the roof shapes
    // (`fill-extrusion-roof-shape`), whose normal is the roof face's own in a_normal_ed.
    // y: the edge (`fill-extrusion-edge-width`, see `packEdge` and `packRoofEdge`); z, w: on a wall, this vertex's
    // distance along it and the wall's length, in tile units, for the distance to its corners.
    {name: 'a_roof',         components: 4, type: 'Uint16'},
], 4);

export const centroidAttributes: StructArrayLayout = createLayout([
    {name: 'a_centroid', components: 2, type: 'Int16'}
], 4);

export default layout;
export const members: StructArrayMember[] = layout.members;
export const size: number = layout.size;
export const alignment: number = layout.alignment;
