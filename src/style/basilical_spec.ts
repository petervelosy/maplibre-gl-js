/**
 * The style properties of the Basilical Heritage fork, as the MapLibre Native fork defines them (its
 * scripts/style-spec-reference/v8.json): one style draws the same in the apps and on the web. Added to the spec this
 * package imports before anything reads it -- the generated property files import this first -- so they are
 * generated, evaluated and validated as the spec's own.
 */
/* eslint-disable @stylistic/quotes, @stylistic/quote-props */
import {latest} from '@maplibre/maplibre-gl-style-spec';

export const basilicalSpec: Record<string, Record<string, unknown>> = {
    "layout_fill-extrusion": {
        "fill-extrusion-roof-shape": {
            "type": "enum",
            "values": {
                "flat": {
                    "doc": "A flat top (the default)."
                },
                "gabled": {
                    "doc": "Two sloped faces meeting at a ridge along the footprint's long axis, with triangular gable walls."
                },
                "hipped": {
                    "doc": "Four sloped faces: like gabled but the ridge ends are sloped too."
                },
                "half-hipped": {
                    "doc": "Gabled with the top of each gable clipped by a small hip."
                },
                "pyramidal": {
                    "doc": "Faces sloping from every edge to one apex over the centre."
                },
                "dome": {
                    "doc": "A rounded dome over the centre."
                },
                "onion": {
                    "doc": "An onion-shaped dome ending in a point."
                },
                "cone": {
                    "doc": "Like pyramidal; intended for round footprints."
                },
                "skillion": {
                    "doc": "One single sloped face."
                },
                "gambrel": {
                    "doc": "Gabled with two slopes on each side (barn roof)."
                },
                "mansard": {
                    "doc": "Hipped with two slopes on each side."
                },
                "round": {
                    "doc": "A half-cylinder along the footprint's long axis."
                },
                "gabled_height_moved": {
                    "doc": "Gabled, the front face (towards the direction) reaching half the height and a wall along the ridge up to the back face."
                },
                "saltbox": {
                    "doc": "Gabled with the ridge 0.7 of the way to the back: the front face runs down to the eaves, the back face stops higher."
                },
                "side_hipped": {
                    "doc": "Half of a hipped roof: the ridge along the direction, a gable at the back and a hip on the side the direction points to."
                },
                "side_half-hipped": {
                    "doc": "Half of a half-hipped roof: the ridge along the direction, a gable at the back and a clipped gable on the side the direction points to."
                },
                "hipped-and-gabled": {
                    "doc": "Hipped up to half its height, with a small gable above each hip (a Dutch gable)."
                },
                "bellcast_gable": {
                    "doc": "Gabled, each face flattening to half its pitch near the eaves."
                },
                "crosspitched": {
                    "doc": "Two gabled roofs crossing at right angles: a gable on every side."
                },
                "sawtooth": {
                    "doc": "A row of teeth with ridges along the long axis, each sloping down towards the direction."
                },
                "butterfly": {
                    "doc": "Two faces sloping down to a valley along the footprint's long axis."
                },
                "concave": {
                    "doc": "Like skillion, the slope a concave curve: steep at the high side, level at the low side."
                },
                "many": {
                    "doc": "The roof is modelled in building parts: a flat top."
                },
                "tree": {
                    "doc": "A tree's round crown, as wide as the footprint and the roof height tall, on the extrusion's height; no walls."
                },
                "tree-conifer": {
                    "doc": "A conifer's crown in whorls narrowing to a point; no walls."
                },
                "tree-pine": {
                    "doc": "A pine's crown, broad and flat-topped; no walls."
                }
            },
            "default": "flat",
            "doc": "Shape of the roof drawn on top of the extrusion, after the OpenStreetMap Simple 3D Buildings `roof:shape` values. The roof rises above `fill-extrusion-height`.",
            "expression": {
                "interpolated": false,
                "parameters": [
                    "zoom",
                    "feature"
                ]
            },
            "property-type": "data-driven"
        },
        "fill-extrusion-roof-height": {
            "type": "number",
            "default": 0,
            "minimum": 0,
            "units": "meters",
            "doc": "Height of the roof above `fill-extrusion-height`. 0 (the default) picks a plausible height for the shape and footprint.",
            "expression": {
                "interpolated": false,
                "parameters": [
                    "zoom",
                    "feature"
                ]
            },
            "property-type": "data-driven"
        },
        "fill-extrusion-roof-direction": {
            "type": "number",
            "default": -1,
            "units": "degrees",
            "doc": "Compass direction (0 = north, 90 = east) the roof slopes down towards (skillion, concave), that its ridge runs along (side_hipped, side_half-hipped) or that its ridge runs across (the others: the side its main face looks to), after OpenStreetMap `roof:direction`. Negative (the default) derives the direction from the footprint's longest edge.",
            "expression": {
                "interpolated": false,
                "parameters": [
                    "zoom",
                    "feature"
                ]
            },
            "property-type": "data-driven"
        },
        "fill-extrusion-edge-width": {
            "type": "number",
            "default": 0,
            "minimum": 0,
            "maximum": 31,
            "units": "pixels",
            "doc": "Width of a darker edge drawn along the outline of each extrusion: at its corners and along the top (and the bottom, where it stands on something) of every wall, and just inside the edge of its top. Constant on screen at any zoom and pitch, so buildings that touch read as separate buildings. A corner is only edged where the outline turns by more than 30 degrees, so curved walls drawn as many short segments stay smooth. 0 (the default) draws no edge.",
            "expression": {
                "interpolated": false,
                "parameters": [
                    "zoom",
                    "feature"
                ]
            },
            "property-type": "data-driven"
        },
        "fill-extrusion-walls": {
            "type": "number",
            "default": 1,
            "minimum": 0,
            "maximum": 1,
            "doc": "1 (the default) draws the extrusion's walls; 0 draws only its top or roof, seen from above and from below, as a roof open at the sides is (OSM `wall=no`).",
            "expression": {
                "interpolated": false,
                "parameters": [
                    "zoom",
                    "feature"
                ]
            },
            "property-type": "data-driven"
        },
        "fill-extrusion-edge-group": {
            "type": "number",
            "default": 0,
            "doc": "Extrusions that share a non-zero group are one building in pieces (OpenStreetMap `building:part`s): where two of them touch side by side, `fill-extrusion-edge-width` draws no edge between them, so a building modelled in parts reads as one building. An extrusion overlapping another of its group (an outline and its parts) keeps its outside edge. 0 (the default) belongs to no group.",
            "expression": {
                "interpolated": false,
                "parameters": [
                    "zoom",
                    "feature"
                ]
            },
            "property-type": "data-driven"
        },
        "fill-extrusion-terrain-alignment": {
            "type": "enum",
            "values": {
                "level": {
                    "doc": "The extrusion is raised by the terrain elevation at the centre of its footprint, and its top is level (the default): a building, whose roof stays level on a slope."
                },
                "ground": {
                    "doc": "Every point of the extrusion stands on the terrain under it, and its top follows the slope by the same height: for walls and ruins that run up and down a hillside. Long edges are divided into pieces of about 8 metres so the base follows the ground between corners."
                }
            },
            "default": "level",
            "doc": "How an extrusion stands on 3D terrain. Either way its foot stands on the ground under each corner, with a basement below that, so no side of it hangs in the air. No effect without terrain.",
            "expression": {
                "interpolated": false,
                "parameters": [
                    "zoom",
                    "feature"
                ]
            },
            "property-type": "data-driven"
        }
    },
    "layout_line": {
        "line-terrain-alignment": {
            "type": "enum",
            "values": {
                "drape": {
                    "doc": "The line is drawn into the map image that is laid over the terrain, as every other line (the default). On a steep slope the image is stretched, and the line with it."
                },
                "surface": {
                    "doc": "The line is drawn in 3D on the terrain surface: each point stands on the ground under it, the line keeps its width on the screen whatever the slope, and the terrain in front of it hides it. For lines with a point every few metres along the ground, such as contour lines; a line whose points are far apart cuts through the ground between them. Solid lines only: a dashed, gradient or pattern line is draped."
                }
            },
            "default": "drape",
            "doc": "How a line is drawn on 3D terrain. No effect without terrain.",
            "expression": {
                "interpolated": false,
                "parameters": []
            },
            "property-type": "constant"
        }
    },
    "layout_symbol": {
        "symbol-extrusion-anchor": {
            "type": "string",
            "default": "",
            "doc": "The id of the extrusion a point-placed symbol stands on: on 3D terrain, every fill-extrusion feature of that id (`promoteId`) is raised by the ground under the symbol's anchor, in every tile and at every zoom, as the symbol is, so a pin lifted by `symbol-z-offset` to its building's height stands on its roof wherever the ground under the building's middle lies higher or lower than under the pin. A feature no symbol of a layer that sets this stands on is raised as before. Empty (the default) names none.",
            "expression": {
                "interpolated": false,
                "parameters": [
                    "zoom",
                    "feature"
                ]
            },
            "property-type": "data-driven"
        },
        "symbol-z-lift": {
            "type": "number",
            "default": 0,
            "minimum": 0,
            "units": "pixels",
            "doc": "A point-placed symbol stands this much higher than `symbol-z-offset` puts it, as a length on the screen: converted to metres at the current zoom, frame by frame, so that it is the same at every zoom, as the symbol's own size is. A stem (`symbol-stem-base`) reaches up the whole way. The symbol is placed and collides where it is drawn.",
            "expression": {
                "interpolated": true,
                "parameters": [
                    "zoom"
                ]
            },
            "property-type": "data-constant"
        },
        "symbol-min-distance": {
            "type": "number",
            "default": 0,
            "minimum": 0,
            "units": "pixels",
            "doc": "A symbol is not placed where another symbol of this layer with the same evaluated `icon-image` and `text-field` is already placed within this many pixels on the screen, measured between their anchors: a route's waymark drawn along each of its ways is not repeated on nearly every way when the map is zoomed out, while the marks of two different routes do not hide each other. It holds across features and across tiles, in every placement as the map moves and zooms, and with `icon-allow-overlap` and `text-allow-overlap` as well; a symbol it leaves out fades as one hidden by a collision does. Which of two symbols stays is decided as for a collision: the one placed first. 0 (the default) turns it off. OsmAnd's `textMinDistance` and the `min_distance` around road shields in Organic Maps do the same.",
            "expression": {
                "interpolated": true,
                "parameters": [
                    "zoom"
                ]
            },
            "property-type": "data-constant"
        },
        "symbol-local-minzoom": {
            "type": "number",
            "doc": "The symbol is placed only where its local zoom is at least this much. A symbol's local zoom is the map's zoom where it stands: the map's zoom at the centre of the screen, less one for each doubling of its distance from the camera beyond the centre's, measured along the view as the size of what is drawn there is (and so where it is drawn: on the terrain, raised by `symbol-z-offset`). In a tilted view a symbol a long way off is drawn as small as at a lower zoom, and with this it is as sparse as at that zoom too, rather than as dense as the symbols at the centre; on a flat map every symbol's local zoom is the map's, and nothing changes. A symbol left out by it is not placed, as one hidden by a collision: it takes no room from others and fades out as such, and it is left out with `*-allow-overlap` as well. Unset (the default), every symbol may be placed. Evaluated per feature where the symbol is laid out, as `symbol-sort-key` is; a value that depends on the zoom is taken at the zoom of the tile, not the map's.",
            "expression": {
                "interpolated": true,
                "parameters": [
                    "zoom",
                    "feature"
                ]
            },
            "property-type": "data-driven"
        },
        "symbol-local-maxzoom": {
            "type": "number",
            "doc": "The symbol is placed only where its local zoom (see `symbol-local-minzoom`) is below this: the farther counterpart of `symbol-local-minzoom`, as a layer's `maxzoom` is of its `minzoom`. With two layers of one source, one drawing a feature in full from a local zoom and the other in less from below it, each feature is drawn by one of them, the nearer ones in full and the farther ones in less, where `text-local-minzoom` cannot say it: an icon fitted to its text that is to fit a shorter text farther off. A symbol left out by it is not placed, as one hidden by a collision. Unset (the default), it has no upper bound.",
            "expression": {
                "interpolated": true,
                "parameters": [
                    "zoom",
                    "feature"
                ]
            },
            "property-type": "data-driven"
        },
        "text-local-minzoom": {
            "type": "number",
            "doc": "The symbol's text is placed only where its local zoom (see `symbol-local-minzoom`) is at least this much; below it the icon is placed alone, as one with `text-optional` is where its text does not fit, and is shown or hidden by its own collision box. A symbol drawn farther off thus shows less of itself before it is left out altogether: its name, then (with `symbol-local-minzoom` set lower) its icon. Below `symbol-local-minzoom` the whole symbol is left out whatever this says. An icon fitted to its text (`icon-text-fit`) keeps the size it was fitted to. Unset (the default), the text is placed with the icon.",
            "expression": {
                "interpolated": true,
                "parameters": [
                    "zoom",
                    "feature"
                ]
            },
            "property-type": "data-driven"
        },
        "symbol-local-scale": {
            "type": "number",
            "default": 1,
            "minimum": 0,
            "maximum": 1,
            "doc": "Below 1, a point-placed symbol is drawn smaller the farther it stands up a tilted view, down to this factor of its size, and collides at the size it is drawn at, so that more of the far symbols fit. How far it stands is how far its local zoom (see `symbol-local-minzoom`) is below the map's zoom, and `symbol-local-scale-range` says over which distances it shrinks. The factor multiplies whatever the perspective already does to the symbol's size; icon and text shrink together about the anchor, with their offsets and `icon-text-fit` padding. It is worked out from the distance in every frame and in every placement, so a symbol grows smoothly as it comes nearer, without steps. On a flat map every symbol is at the map's zoom and keeps its size. Symbols placed along lines ignore it. 1 (the default) leaves every symbol at its size.",
            "expression": {
                "interpolated": true,
                "parameters": [
                    "zoom"
                ]
            },
            "property-type": "data-constant"
        },
        "symbol-local-scale-range": {
            "type": "array",
            "value": "number",
            "length": 2,
            "default": [
                0.5,
                2
            ],
            "units": "zooms",
            "doc": "Where `symbol-local-scale` takes effect, as two distances in zooms below the map's zoom: a symbol whose local zoom is less than the first below it keeps its size, one more than the second below it is drawn at `symbol-local-scale`, and in between the factor eases from one to the other, its rate of change rising and falling smoothly at both ends. One zoom below the map's is twice the centre's distance from the camera.",
            "expression": {
                "interpolated": true,
                "parameters": [
                    "zoom"
                ]
            },
            "property-type": "data-constant"
        },
        "symbol-occlusion-opacity": {
            "type": "number",
            "default": 1,
            "minimum": 0,
            "maximum": 1,
            "doc": "Below 1, the layer's symbols take their place in 3D: where an extrusion (or anything else that writes depth) stands in front of a symbol, that part of it is drawn at this opacity only, so a pin behind a building reads as behind it. The symbol is drawn at the depth of its anchor (lifted by `symbol-z-offset`); the part of a label below its anchor on screen at the depth of the ground there. 1 (the default) draws symbols over everything, as before.",
            "expression": {
                "interpolated": false,
                "parameters": [
                    "zoom"
                ]
            },
            "property-type": "data-constant"
        },
        "symbol-stem-base": {
            "type": "number",
            "default": 0,
            "minimum": 0,
            "units": "meters",
            "doc": "Set, a point-placed symbol lifted by `symbol-z-offset` stands on a stem: a line from this height, metres above the ground, up to the symbol, ending in a foot at this height. The stem is the style image `symbol-stem`, stretched along it at its own width; the foot is the style image `symbol-stem-foot`, centred where the stem begins. Both are drawn with the symbol, placed and faded with it, and take their place among the 3D layers as `symbol-occlusion-opacity` says, while the symbol itself and its text are drawn in front of everything. Unset, there is no stem.",
            "expression": {
                "interpolated": false,
                "parameters": [
                    "zoom",
                    "feature"
                ]
            },
            "property-type": "data-driven"
        },
        "symbol-z-offset": {
            "type": "number",
            "default": 0,
            "minimum": 0,
            "units": "meters",
            "doc": "Height above the ground at which a point-placed symbol stands, in metres: a building's pin on its roof rather than at its foot. The symbol is drawn and collides where its anchor lifted by this much appears on screen, and stays upright. Symbols placed along lines ignore it.",
            "expression": {
                "interpolated": false,
                "parameters": [
                    "zoom",
                    "feature"
                ]
            },
            "property-type": "data-driven"
        }
    },
    "paint_line": {
        "line-band-count": {
            "type": "number",
            "default": 0,
            "minimum": 0,
            "doc": "Set, the line is one of a bundle of this many bands side by side, touching, each `line-width` divided by this count wide: routes running together, one band per route. The line is drawn along its own centreline, `line-width` wide, and colours only its band, the slice of its width that `line-band-offset` says, so every band of a bundle keeps its distance from the centre through every join and cap, and the bundle turns as one line. The edges between bands are hard; only the bundle's outer edge is antialiased. Where two lines of a bundle meet at a corner, their caps are drawn under the lines, and the bands nearer the centre of their line over those farther out, so that each band meets its own through the corner as in a join; the round join of a turn sharper than 120 degrees draws its caps as the outside of the turn. A cap at the end of a line knows no turn: past a corner sharper than a right angle between two lines, a sliver of a band can show in the next. The bands of a ring (offsets 0 and 0.5, 1 and 1.5, 2 and 2.5) are drawn in one pass, so a bundle's bands are best all whole or all half numbers. 0 (the default) draws an ordinary line. Solid lines only: ignored for a dashed, gradient or pattern line, and with `line-gap-width` or `line-offset`.",
            "transition": false,
            "expression": {
                "interpolated": false,
                "parameters": [
                    "zoom",
                    "feature"
                ]
            },
            "property-type": "data-driven"
        },
        "line-band-offset": {
            "type": "number",
            "default": 0,
            "units": "bands",
            "doc": "Which band of the bundle the line colours (`line-band-count`), as the band's centre's distance from the line's centre, in band widths: -0.5 and 0.5 for two bands, -1, 0 and 1 for three. Positive is to the right of the line's direction, as `line-offset` is. A band that reaches the line's edge is antialiased there; its other edges are hard.",
            "transition": false,
            "expression": {
                "interpolated": false,
                "parameters": [
                    "zoom",
                    "feature"
                ]
            },
            "property-type": "data-driven"
        },
        "line-local-minzoom": {
            "type": "number",
            "doc": "The line is drawn only where its local zoom (see `symbol-local-minzoom`) is at least this much, fading in over the half zoom below it: from nothing at half a zoom less to the whole line at this zoom. In a tilted view the far part of a line is drawn as small as at a lower zoom, and with this it is left out there as a map zoomed out to that zoom would leave it out (by a filter or a `minzoom` on the zoom), rather than drawn as densely as near the centre in a band squeezed thin by the distance; on a flat map the local zoom is the map's everywhere, and the line is drawn or not as a whole. Measured per pixel, at the point of the line drawn there (on the terrain with `line-terrain-alignment: surface`). Not applied to a line draped over the terrain, whose image is drawn once for every view, nor to a gradient or pattern line. A feature for which it evaluates to nothing is drawn as with 0. Unset (the default), the line is drawn at every distance, at no cost.",
            "transition": false,
            "expression": {
                "interpolated": true,
                "parameters": [
                    "zoom",
                    "feature"
                ]
            },
            "property-type": "data-driven"
        }
    },
    "paint_fill-extrusion": {
        "fill-extrusion-mask": {
            "type": "number",
            "default": 0,
            "minimum": 0,
            "doc": "Before any later layer is drawn, write this layer's footprints into the depth buffer as flat boxes this much taller than `fill-extrusion-height` (0.5 = half again as tall), so that extrusions drawn after it cannot appear inside them. 0, the default, writes no such mask. Use it where another source draws the same buildings as plain boxes and those boxes would otherwise stand inside the roofs this layer draws.",
            "transition": false,
            "expression": {
                "interpolated": false,
                "parameters": [
                    "zoom"
                ]
            },
            "property-type": "data-constant"
        }
    }
};

for (const [group, properties] of Object.entries(basilicalSpec)) {
    const spec = latest[group as keyof typeof latest] as unknown as Record<string, unknown>;
    for (const [name, property] of Object.entries(properties)) {
        if (!(name in spec)) spec[name] = property;
    }
}
