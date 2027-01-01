/* WebGL2 viewport: orbit camera, per-material shading, and axis correction.
 *
 * Geometry arrives already triangulated from the WebAssembly core, so this
 * only uploads buffers and draws.
 *
 * Shading is physically based: a GGX specular lobe over a Lambert diffuse,
 * lit by one sun and by an analytic studio environment. A car is mostly
 * reflections, so the environment — not the sun — is what makes it read as a
 * real surface, and the same environment is drawn behind the model so what it
 * reflects is what you can see.
 */
'use strict';

const FbxViewer = (function () {
  /* Below this, a material is drawn in the blended pass. Some exporters write
   * 0.999 for "opaque", which is not worth a second pass. */
  const OPAQUE = 0.996;

  /* How far a lens throws what is seen through it, as a share of the model's
   * own radius for a surface turned a whole unit out of its sheet.
   *
   * A headlight's reflector stands some eight centimetres behind its glass and
   * glass bends light by a third of the slope it meets it at, which on a car
   * two metres in radius is a little over a hundredth. Twice that is drawn:
   * the ribs are a pixel or two wide at the distance a car is looked at from,
   * and what they do there is the whole of what makes the glass visible. */
  const LENS_THROW = 0.022;

  /* What a material says about its own coverage, as the shader numbers it.
   * `BLEND` takes the alpha of its colour texture as it is; `MASK` cuts the
   * surface away below the threshold beside it and is solid everywhere else.
   * Anything the file did not say is opaque. */
  const ALPHA_MODES = { BLEND: 1, MASK: 2, OPAQUE: 0 };

  /* How far a grain is allowed to lighten or darken the surface under it.
   *
   * A grain is taken as neutral at its own average, which means dividing by
   * that average — and a map that is almost black, or one whose alpha came
   * back as nothing, asks to be multiplied by a number with no ceiling. An
   * Audi S8's paint asks for ten and gets eight. Read from here by the export
   * as well, since what is written out has to be what was on screen. */
  const GRAIN_FLOOR = 0.1;
  const GRAIN_CEILING = 8;

  /* How many rows of the palette a material takes, and the power a plain
   * Schlick Fresnel rises over.
   *
   * Five is the shape of the term every file but a game's own implies, so it
   * is what a material that states no exponent gets — and it is the ceiling
   * on a stated one as well, since the number is there to say a surface
   * reflects across more of itself than a fifth power does, never less. */
  /* How many of a car's own lamps the viewer will carry as lights. The
   * busiest of the 135 cars to hand states sixteen. */
  const MAX_LIGHTS = 24;

  const PALETTE_ROWS = 13;

  /* The square every picture used to be resampled into, whatever shape or size
   * it was written at. Kept as the floor a layer is never taken below, so a
   * car carrying a hundred of them is resident in exactly as much memory as it
   * always was. See `_layerSize`. */
  const BASELINE_EDGE = 1024;

  /* And what a whole array of them is allowed to come to, in texels: 48
   * million, which is 192 MB at four bytes each and around 256 MB once the mip
   * chain is on top. It is what decides whether a set of pictures is small
   * enough to be given more than the floor — seven 4096 sheets are not and come
   * down to 2048, which is still four times the texels they used to reach the
   * GPU with. */
  const LAYER_BUDGET = 48 * 1024 * 1024;

  /* The line round the part picked with the mouse: how far out it reaches, in
   * pixels of the canvas as it is shown, and what colour it is. Orange, which
   * is the one hue nothing a car is painted competes with — and the same hue
   * the list uses to mark a material, the two being told apart by one being a
   * line and the other a wash. */
  const OUTLINE_WIDTH = 2;
  const OUTLINE_COLOUR = [1.0, 0.47, 0.09];
  const SCHLICK_POWER = 5;

  /* The three-quarter view a model opens on. */
  const VIEW_YAW = 0.9;
  const VIEW_PITCH = 0.28;
  const QUARTER_TURN = Math.PI / 2;

  /* The places a model can be looked at. Each is the analytic sky the model
   * and the backdrop share (in linear radiance), the sun that casts the
   * ground shadow, a bounce term for what a surface facing away from all of
   * that still gathers, and a pair of stops for the backdrop gradient — a car
   * reads differently in a showroom than under a street lamp, so a handful
   * are offered.
   *
   * `studio` is measured rather than guessed: every `.kn5` here ships its own
   * preview of this exact room, and those say what it is more exactly than a
   * description could. The backdrop in them reads 0,0,0 to the byte, and a
   * Jaguar's chrome bumper — a mirror, so a picture of the room — is black
   * across the whole of itself but for one white streak along its top edge.
   * So the walls are nearly out and the panel is bright, which is why its
   * `backdropTop`/`backdropBase` sit near zero while `softbox` is the
   * brightest number here: what makes a panel look wet is a dark surround
   * with something bright in it to catch, and an even grey wash gives it
   * nothing to reflect. `bounce` is the floor doing the same job from below —
   * a photographic set puts fill at floor level where the camera is not
   * pointing, so a surface facing down gathers more than the near-black
   * backdrop it is not looking at; a chrome bumper in those previews is black
   * across its whole underside, and a diffuse panel over the same floor is
   * not. The other four presets are not showrooms and carry no such evidence,
   * so their `bounce` and backdrop stops are the flat colour the author gave
   * their `backdrop` — `backdropColour` used at one stop is a flat fill. */
  const ENVIRONMENTS = {
    studio: {
      zenith: [0.150, 0.158, 0.176], horizon: [0.400, 0.414, 0.446],
      ground: [0.010, 0.010, 0.013], softbox: [1.500, 1.515, 1.570],
      sun: [1.750, 1.700, 1.605], sunDir: [0.42, 0.74, 0.50],
      backdrop: [0.086, 0.094, 0.114, 1], bounce: [0.210, 0.216, 0.230],
      backdropTop: [0.00035, 0.00040, 0.00055],
      backdropBase: [0.00220, 0.00235, 0.00280],
    },
    garage: {
      zenith: [0.030, 0.034, 0.040], horizon: [0.150, 0.152, 0.165],
      ground: [0.022, 0.021, 0.020], softbox: [0.700, 0.650, 0.580],
      sun: [2.200, 1.900, 1.500], sunDir: [0.45, 0.75, 0.45],
      backdrop: [0.052, 0.048, 0.043, 1], bounce: [0.022, 0.021, 0.020],
      backdropTop: [0.052, 0.048, 0.043], backdropBase: [0.052, 0.048, 0.043],
    },
    day: {
      zenith: [0.200, 0.320, 0.480], horizon: [0.550, 0.600, 0.650],
      ground: [0.060, 0.070, 0.060], softbox: [1.200, 1.250, 1.300],
      sun: [5.000, 4.800, 4.400], sunDir: [0.25, 0.90, 0.35],
      backdrop: [0.100, 0.130, 0.170, 1], bounce: [0.060, 0.070, 0.060],
      backdropTop: [0.100, 0.130, 0.170], backdropBase: [0.100, 0.130, 0.170],
    },
    dusk: {
      zenith: [0.070, 0.080, 0.130], horizon: [0.500, 0.340, 0.200],
      ground: [0.020, 0.016, 0.014], softbox: [0.200, 0.180, 0.160],
      sun: [2.800, 1.700, 0.900], sunDir: [0.60, 0.35, 0.45],
      backdrop: [0.070, 0.052, 0.040, 1], bounce: [0.020, 0.016, 0.014],
      backdropTop: [0.070, 0.052, 0.040], backdropBase: [0.070, 0.052, 0.040],
    },
    night: {
      zenith: [0.010, 0.014, 0.030], horizon: [0.030, 0.036, 0.060],
      ground: [0.006, 0.007, 0.010], softbox: [0.050, 0.060, 0.090],
      sun: [0.350, 0.380, 0.500], sunDir: [0.30, 0.55, 0.50],
      backdrop: [0.015, 0.018, 0.028, 1], bounce: [0.006, 0.007, 0.010],
      backdropTop: [0.015, 0.018, 0.028], backdropBase: [0.015, 0.018, 0.028],
    },
  };

  /* Shared by the model, background and ground shaders: the environment as
   * uniforms, so a preset can be swapped in without recompiling anything.
   * A bright horizon band is what paint and chrome pick up. */
  const ENVIRONMENT = `
  uniform vec3 ENV_ZENITH;
  uniform vec3 ENV_HORIZON;
  uniform vec3 ENV_GROUND;
  uniform vec3 ENV_SOFTBOX;
  uniform vec3 SUN_COLOUR;
  uniform vec3 SUN_DIR;
  uniform vec3 ENV_BOUNCE;
  uniform vec3 BACKDROP_TOP;
  uniform vec3 BACKDROP_BASE;

  vec3 backdropColour(vec3 dir) {
    return mix(BACKDROP_BASE, BACKDROP_TOP, smoothstep(-0.15, 0.55, dir.y));
  }

  /** Radiance arriving from direction dir, sun excluded. */
  vec3 environmentColour(vec3 dir) {
    float t = clamp(dir.y, -1.0, 1.0);
    // A narrow band where the halves meet: wide enough to catch a curved
    // panel, tight enough to read as a horizon rather than a grey wash.
    vec3 base = t >= 0.0
      ? mix(ENV_HORIZON, ENV_ZENITH, smoothstep(0.0, 0.16, t))
      : mix(ENV_HORIZON, ENV_GROUND, smoothstep(0.0, 0.45, -t));
    // An overhead softbox, so bonnets and roofs have something to reflect.
    return base + ENV_SOFTBOX * smoothstep(0.62, 0.99, t);
  }

  /** Cosine-weighted average of that environment about a normal. */
  vec3 environmentIrradiance(vec3 n) {
    vec3 sky = mix(ENV_HORIZON, ENV_ZENITH, 0.55) + ENV_SOFTBOX * 0.06;
    vec3 ground = mix(ENV_BOUNCE, ENV_GROUND, 0.35);
    return mix(ground, sky, clamp(n.y * 0.5 + 0.5, 0.0, 1.0));
  }

  /** What a surface of this roughness reflects: sharp, then blurring out. */
  vec3 environmentSpecular(vec3 r, float roughness) {
    return mix(environmentColour(r), environmentIrradiance(r),
               clamp(roughness * 1.4, 0.0, 1.0));
  }

  // Filmic curve, so highlights roll off instead of clipping to white.
  vec3 toneMap(vec3 x) {
    return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
  }

  // Linear -> sRGB, the real piecewise transfer rather than a 2.2 power.
  vec3 encodeSrgb(vec3 c) {
    vec3 low = c * 12.92;
    vec3 high = 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055;
    return mix(low, high, step(vec3(0.0031308), c));
  }`;

  /* Shared by the model and the ground: how much sun reaches a point.
   *
   * The map is rendered once per mesh from the sun's direction, so orbiting
   * the camera costs nothing. Comparison sampling gives 2x2 filtering in the
   * hardware, and four taps around the point soften the edge further. */
  const SHADOW_LOOKUP = `
  uniform highp sampler2DShadow uShadowMap;
  uniform mat4 uShadowMatrix;
  uniform float uShadowTexel;   // one texel in shadow-map space
  uniform int uShadowReady;

  float sunlight(vec3 worldPosition, float slope) {
    if (uShadowReady == 0) return 1.0;
    vec4 shadowPosition = uShadowMatrix * vec4(worldPosition, 1.0);
    vec3 coord = shadowPosition.xyz / shadowPosition.w * 0.5 + 0.5;
    // Nothing outside the map is in shadow: it simply was not drawn.
    if (coord.x < 0.0 || coord.x > 1.0 || coord.y < 0.0 || coord.y > 1.0
        || coord.z > 1.0) return 1.0;
    // A surface facing away from the sun needs more slack against its own depth.
    coord.z -= mix(0.0015, 0.006, clamp(slope, 0.0, 1.0));
    float sum = 0.0;
    for (int y = -1; y <= 1; y += 2) {
      for (int x = -1; x <= 1; x += 2) {
        vec2 at = coord.xy + vec2(float(x), float(y)) * uShadowTexel;
        sum += texture(uShadowMap, vec3(at, coord.z));
      }
    }
    return sum * 0.25;
  }`;

  /* Depth only, from the sun's point of view. */
  const SHADOW_VERTEX = `#version 300 es
  precision highp float;
  layout(location = 0) in vec3 aPosition;
  layout(location = 4) in float aPart;
  uniform mat4 uShadowMatrix;
  uniform mat4 uModel;

  /* Pulling a scene apart: every part slides away from the middle, along the
   * line from the model's centre to its own, so nothing crosses anything else
   * and each piece ends up where you would expect to find it. */
  uniform highp sampler2D uParts;   // one texel per part: its centre
  uniform int uPartCount;
  uniform float uExplode;
  uniform vec3 uCentre;

  /* Whether the car's config takes this part away. Answered in the vertex
   * stage and in every one of them, so a part the file hides is gone from the
   * picture and from the shadow it would have dropped alike. */
  bool takenAway(float part) {
    if (uPartCount <= 0) return false;
    int index = int(part + 0.5);
    if (index < 0 || index >= uPartCount) return false;
    return texelFetch(uParts, ivec2(index, 3), 0).a > 0.5;
  }

  vec3 explode(vec3 position, float part) {
    if (uExplode <= 0.0 || uPartCount <= 0) return position;
    int index = int(part + 0.5);
    if (index < 0 || index >= uPartCount) return position;
    vec3 centre = texelFetch(uParts, ivec2(index, 0), 0).xyz;
    return position + (centre - uCentre) * uExplode;
  }

  /* Where the animation beside the car puts this part.
   *
   * A clip states a node's whole local placement per key, and the vertices
   * here are already baked into the model's own space by the placement the
   * file had. So what arrives is the difference between the two — the animated
   * world matrix over the inverse of the original — which is a matrix per part
   * and nothing per vertex, and lets a door swing without the scene being
   * built again.
   *
   * Three rows of a 3x4: the fourth is (0, 0, 0, 1) on everything a clip can
   * hold, so it is not stored and not read. */
  uniform highp sampler2D uAnim;
  uniform int uAnimated;

  vec3 animate(vec3 position, float part) {
    if (uAnimated == 0 || uPartCount <= 0) return position;
    int index = int(part + 0.5);
    if (index < 0 || index >= uPartCount) return position;
    vec4 point = vec4(position, 1.0);
    return vec3(dot(texelFetch(uAnim, ivec2(index, 0), 0), point),
                dot(texelFetch(uAnim, ivec2(index, 1), 0), point),
                dot(texelFetch(uAnim, ivec2(index, 2), 0), point));
  }
  void main() {
    // A part the car takes away is put outside the clip volume: gone from
    // the picture, from the shadow it would have dropped and from what the
    // mouse can land on, without the scene being built again.
    if (takenAway(aPart)) { gl_Position = vec4(0.0, 0.0, 2.0, 1.0); return; }
    gl_Position = uShadowMatrix * uModel
      * vec4(explode(animate(aPosition, aPart), aPart), 1.0);
  }`;

  const SHADOW_FRAGMENT = `#version 300 es
  precision highp float;
  void main() {}`;

  /* The floor the model stands on: a disc under the scene, fading out. */
  const GROUND_VERTEX = `#version 300 es
  precision highp float;
  layout(location = 0) in vec2 aCorner;
  uniform mat4 uModelView;
  uniform mat4 uProjection;
  uniform float uRadius;
  uniform float uHeight;
  out vec3 vWorld;
  void main() {
    vWorld = vec3(aCorner.x * uRadius, uHeight, aCorner.y * uRadius);
    gl_Position = uProjection * uModelView * vec4(vWorld, 1.0);
  }`;

  const GROUND_FRAGMENT = `#version 300 es
  precision highp float;
  in vec3 vWorld;
  uniform float uRadius;
  out vec4 fragColour;
${ENVIRONMENT}
${SHADOW_LOOKUP}

  void main() {
    // Lit by the sky above it, darkened where the model blocks the sun.
    float shadow = sunlight(vWorld, 0.0);
    vec3 sky = mix(ENV_HORIZON, ENV_ZENITH, 0.55) + ENV_SOFTBOX * 0.06;
    /* A showroom floor is dark and the car is the lit thing on it. Measured
     * off the previews the cars ship: theirs sits at 17,19,21 against a
     * backdrop of nothing, which is a floor there to catch a shadow rather
     * than to be looked at. Dark enough to read as that and no darker, since
     * the contact shadow has to have something to darken. */
    vec3 albedo = vec3(0.013);
    vec3 lit = albedo * (sky + SUN_COLOUR * max(SUN_DIR.y, 0.0) * shadow * 0.45);

    // A pool of floor around the model rather than a room: solid under it,
    // gone a few radii out, with no edge anywhere to give it away.
    float fade = 1.0 - smoothstep(0.08, 0.5, length(vWorld.xz) / uRadius);
    fragColour = vec4(encodeSrgb(toneMap(lit)), fade);
  }`;

  /* A full-screen triangle showing the environment behind the model. */
  const BACKGROUND_VERTEX = `#version 300 es
  precision highp float;
  out vec2 vClip;
  void main() {
    vec2 corner = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
    vClip = corner * 2.0 - 1.0;
    gl_Position = vec4(vClip, 1.0, 1.0);
  }`;

  const BACKGROUND_FRAGMENT = `#version 300 es
  precision highp float;
  in vec2 vClip;
  uniform mat4 uInvProjection;
  uniform mat3 uViewToWorld;
  out vec4 fragColour;
${ENVIRONMENT}
  void main() {
    vec4 atNear = uInvProjection * vec4(vClip, 1.0, 1.0);
    vec3 dir = normalize(uViewToWorld * normalize(atNear.xyz / atNear.w));
    // Its own, not the room's: see backdropColour above.
    fragColour = vec4(encodeSrgb(toneMap(backdropColour(dir))), 1.0);
  }`;
  /* The line round the part picked with the mouse.
   *
   * Drawn from the same buffer of part numbers the mouse is picked out of, and
   * for the same reason: it is the only thing that knows which part a pixel
   * belongs to, and it already accounts for what is in front of what. So the
   * outline is of the part as it is actually seen — a wing half behind a wheel
   * is outlined round the half that shows.
   *
   * A pixel is on the line when it is not the picked part but something within
   * a step of it is. That puts the line just outside the silhouette, which
   * leaves the part itself in its own colours; drawn inside it would cover the
   * thing it is meant to point at. Diagonals included, or the line breaks up
   * on any edge that is not square to the screen.
   *
   * This is what a rim off the surface normal cannot do. A rim only appears
   * where a surface turns away from the eye, so a flat panel seen face-on has
   * no line at all, and on a curved one it is a wash across the whole of the
   * curve rather than a border. The two were tried in that order.
   */
  const OUTLINE_VERTEX = `#version 300 es
  precision highp float;
  void main() {
    vec2 corner = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
    gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
  }`;

  const OUTLINE_FRAGMENT = `#version 300 es
  precision highp float;
  uniform highp sampler2D uIds;   // one part number a pixel, as the pick pass writes them
  uniform highp sampler2D uPicked; // one part a texel, non-zero where it is picked
  uniform vec2 uTexel;            // one pixel, in the buffer's own coordinates
  uniform float uPartCount;       // how wide that list of parts is
  uniform float uWidth;           // how many pixels out the line reaches
  uniform vec3 uColour;
  out vec4 fragColour;

  /* Which part a pixel belongs to. The pick pass writes the number across
   * three channels, low byte first, and nought for the background. */
  float partAt(vec2 at) {
    vec3 said = texture(uIds, at).rgb * 255.0;
    return floor(said.r + 0.5) + floor(said.g + 0.5) * 256.0
      + floor(said.b + 0.5) * 65536.0;
  }

  /* Whether that part is one of the picked ones. Asked of a list rather than
   * against a single number, because several can be picked at once — which is
   * what a merge is asked for over — and the line has to go round the outside
   * of all of them together, not round each. */
  bool picked(float part) {
    if (part < 0.5 || uPartCount < 1.0) return false;
    float index = part - 1.0;               // the pick pass writes one higher
    if (index > uPartCount - 1.0) return false;
    return texture(uPicked, vec2((index + 0.5) / uPartCount, 0.5)).r > 0.5;
  }

  void main() {
    vec2 at = gl_FragCoord.xy * uTexel;
    // Inside the picked parts is left alone: the line goes round them, not
    // over them — and not between two of them that touch, either.
    if (picked(partAt(at))) discard;
    for (float y = -uWidth; y <= uWidth; y += 1.0) {
      for (float x = -uWidth; x <= uWidth; x += 1.0) {
        if (x == 0.0 && y == 0.0) continue;
        if (picked(partAt(at + vec2(x, y) * uTexel))) {
          fragColour = vec4(uColour, 1.0);
          return;
        }
      }
    }
    discard;
  }`;

  const VERTEX_SHADER = `#version 300 es
  precision highp float;
  layout(location = 0) in vec3 aPosition;
  layout(location = 1) in vec3 aNormal;
  layout(location = 2) in float aMaterial;
  layout(location = 3) in vec2 aUv;
  layout(location = 4) in float aPart;

  uniform mat4 uModelView;
  uniform mat4 uProjection;
  uniform mat3 uNormalMatrix;
  uniform mat4 uModel;

  out vec3 vNormal;
  out vec3 vViewPosition;
  out vec3 vWorld;
  out float vMaterial;
  out vec2 vUv;
  flat out int vPart;

  /* Pulling a scene apart: every part slides away from the middle, along the
   * line from the model's centre to its own, so nothing crosses anything else
   * and each piece ends up where you would expect to find it. */
  uniform highp sampler2D uParts;   // one texel per part: its centre
  uniform int uPartCount;
  uniform float uExplode;
  uniform vec3 uCentre;

  /* Whether the car's config takes this part away. Answered in the vertex
   * stage and in every one of them, so a part the file hides is gone from the
   * picture and from the shadow it would have dropped alike. */
  bool takenAway(float part) {
    if (uPartCount <= 0) return false;
    int index = int(part + 0.5);
    if (index < 0 || index >= uPartCount) return false;
    return texelFetch(uParts, ivec2(index, 3), 0).a > 0.5;
  }

  vec3 explode(vec3 position, float part) {
    if (uExplode <= 0.0 || uPartCount <= 0) return position;
    int index = int(part + 0.5);
    if (index < 0 || index >= uPartCount) return position;
    vec3 centre = texelFetch(uParts, ivec2(index, 0), 0).xyz;
    return position + (centre - uCentre) * uExplode;
  }

  /* Where the animation beside the car puts this part.
   *
   * A clip states a node's whole local placement per key, and the vertices
   * here are already baked into the model's own space by the placement the
   * file had. So what arrives is the difference between the two — the animated
   * world matrix over the inverse of the original — which is a matrix per part
   * and nothing per vertex, and lets a door swing without the scene being
   * built again.
   *
   * Three rows of a 3x4: the fourth is (0, 0, 0, 1) on everything a clip can
   * hold, so it is not stored and not read. */
  uniform highp sampler2D uAnim;
  uniform int uAnimated;

  vec3 animate(vec3 position, float part) {
    if (uAnimated == 0 || uPartCount <= 0) return position;
    int index = int(part + 0.5);
    if (index < 0 || index >= uPartCount) return position;
    vec4 point = vec4(position, 1.0);
    return vec3(dot(texelFetch(uAnim, ivec2(index, 0), 0), point),
                dot(texelFetch(uAnim, ivec2(index, 1), 0), point),
                dot(texelFetch(uAnim, ivec2(index, 2), 0), point));
  }

  /* And the way it faces, which a placement changes too — a door that swings
   * ninety degrees and keeps the normals it had is lit as though it were still
   * shut. Held apart from the placement rather than derived from it, because
   * a clip may scale as well as turn: a soft top folds by shrinking to a third
   * of its height, and what turns its normals is the inverse transpose. */
  vec3 animateNormal(vec3 normal, float part) {
    if (uAnimated == 0 || uPartCount <= 0) return normal;
    int index = int(part + 0.5);
    if (index < 0 || index >= uPartCount) return normal;
    return vec3(dot(texelFetch(uAnim, ivec2(index, 3), 0).xyz, normal),
                dot(texelFetch(uAnim, ivec2(index, 4), 0).xyz, normal),
                dot(texelFetch(uAnim, ivec2(index, 5), 0).xyz, normal));
  }

  void main() {
    // A part the car takes away is put outside the clip volume: gone from
    // the picture, from the shadow it would have dropped and from what the
    // mouse can land on, without the scene being built again.
    if (takenAway(aPart)) { gl_Position = vec4(0.0, 0.0, 2.0, 1.0); return; }
    /* Animated first and pulled apart after, so a clip is played on the car
     * the file describes and the explode is a way of looking at whatever came
     * out. Each part still slides along the line to where its middle started,
     * which is what keeps the pieces from crossing. */
    vec3 position = explode(animate(aPosition, aPart), aPart);
    vec4 viewPosition = uModelView * vec4(position, 1.0);
    vViewPosition = viewPosition.xyz;
    // The same space the environment and the shadow map are in: the model
    // placed and turned the right way up, before the camera.
    vWorld = (uModel * vec4(position, 1.0)).xyz;
    vNormal = uNormalMatrix * animateNormal(aNormal, aPart);
    vMaterial = aMaterial;
    vUv = aUv;
    vPart = int(aPart + 0.5);
    gl_Position = uProjection * viewPosition;
  }`;

  /* The same geometry again, drawn as part numbers rather than as a picture,
   * so a click can be answered with the part under it. */
  const PICK_VERTEX = `#version 300 es
  precision highp float;
  layout(location = 0) in vec3 aPosition;
  layout(location = 4) in float aPart;
  uniform mat4 uModelView;
  uniform mat4 uProjection;
  flat out int vPart;

  /* Pulling a scene apart: every part slides away from the middle, along the
   * line from the model's centre to its own, so nothing crosses anything else
   * and each piece ends up where you would expect to find it. */
  uniform highp sampler2D uParts;   // one texel per part: its centre
  uniform int uPartCount;
  uniform float uExplode;
  uniform vec3 uCentre;

  /* Whether the car's config takes this part away. Answered in the vertex
   * stage and in every one of them, so a part the file hides is gone from the
   * picture and from the shadow it would have dropped alike. */
  bool takenAway(float part) {
    if (uPartCount <= 0) return false;
    int index = int(part + 0.5);
    if (index < 0 || index >= uPartCount) return false;
    return texelFetch(uParts, ivec2(index, 3), 0).a > 0.5;
  }

  vec3 explode(vec3 position, float part) {
    if (uExplode <= 0.0 || uPartCount <= 0) return position;
    int index = int(part + 0.5);
    if (index < 0 || index >= uPartCount) return position;
    vec3 centre = texelFetch(uParts, ivec2(index, 0), 0).xyz;
    return position + (centre - uCentre) * uExplode;
  }

  /* Where the animation beside the car puts this part.
   *
   * A clip states a node's whole local placement per key, and the vertices
   * here are already baked into the model's own space by the placement the
   * file had. So what arrives is the difference between the two — the animated
   * world matrix over the inverse of the original — which is a matrix per part
   * and nothing per vertex, and lets a door swing without the scene being
   * built again.
   *
   * Three rows of a 3x4: the fourth is (0, 0, 0, 1) on everything a clip can
   * hold, so it is not stored and not read. */
  uniform highp sampler2D uAnim;
  uniform int uAnimated;

  vec3 animate(vec3 position, float part) {
    if (uAnimated == 0 || uPartCount <= 0) return position;
    int index = int(part + 0.5);
    if (index < 0 || index >= uPartCount) return position;
    vec4 point = vec4(position, 1.0);
    return vec3(dot(texelFetch(uAnim, ivec2(index, 0), 0), point),
                dot(texelFetch(uAnim, ivec2(index, 1), 0), point),
                dot(texelFetch(uAnim, ivec2(index, 2), 0), point));
  }

  void main() {
    // A part the car takes away is put outside the clip volume: gone from
    // the picture, from the shadow it would have dropped and from what the
    // mouse can land on, without the scene being built again.
    if (takenAway(aPart)) { gl_Position = vec4(0.0, 0.0, 2.0, 1.0); return; }
    vPart = int(aPart + 0.5);
    gl_Position = uProjection * uModelView
      * vec4(explode(animate(aPosition, aPart), aPart), 1.0);
  }`;

  const PICK_FRAGMENT = `#version 300 es
  precision highp float;
  flat in int vPart;
  out vec4 fragColour;
  void main() {
    // Numbered from one, so that nothing at all reads as zero.
    int id = vPart + 1;
    fragColour = vec4(
      float(id & 255) / 255.0,
      float((id >> 8) & 255) / 255.0,
      float((id >> 16) & 255) / 255.0,
      1.0);
  }`;

  const FRAGMENT_SHADER = `#version 300 es
  precision highp float;

  in vec3 vNormal;
  in vec3 vViewPosition;
  in vec3 vWorld;
  in float vMaterial;
  in vec2 vUv;
  flat in int vPart;

  uniform int uMode;          // 0 file colours, 1 index colours, 2 clay, 3 normals
  uniform vec3 uClayColour;
  //: Row 1 of the part texture: what colour of lens each part is, and whether
  //: it is one at all. A part's own, since a car's lamps share one material.
  uniform highp sampler2D uParts;
  // Explicitly high, since a fragment shader defaults an int to medium and the
  // vertex stage does not — and a uniform whose precision differs between the
  // two is a program that will not link.
  uniform highp int uPartCount;
  uniform sampler2D uPalette;      // two rows per material: colour, then finish
  uniform int uPaletteSize;
  // GLSL ES 3.0 has no default precision for array samplers, unlike sampler2D.
  uniform highp sampler2DArray uTextures; // one layer per distinct image
  // Metallic-roughness maps, stored linear: these are numbers, not a picture.
  uniform highp sampler2DArray uFinish;
  // Bump and normal maps, linear for the same reason.
  uniform highp sampler2DArray uBump;
  uniform highp sampler2DArray uDetail;
  uniform highp sampler2DArray uGlow;
  uniform highp sampler2DArray uNormalDetail;
  /* The game's own per-texel finish. Not sRGB and not a picture: its channels
   * are numbers that weigh the highlight. */
  uniform highp sampler2DArray uAcMaps;
  uniform highp sampler2D uLights;   // three texels a light: see setLightSources
  uniform int uLightCount;
  uniform int uLightsOn;
  uniform mat4 uModel;               // the same one the vertex stage uses
  uniform int uUseTextures;
  /* Whether a game's material is shaded as the game states it or as the PBR
   * approximation derived from it. Row 9 carries both answers, so this is a
   * uniform rather than a rebuild: the palette is not re-derived, regrouped or
   * re-sorted, and nothing crosses between the opaque and the blended halves. */
  uniform int uShaders;
  uniform mat3 uViewToWorld;  // the environment stays put as the camera orbits
  uniform int uPass;          // 0 opaque, 1 blended
  uniform float uOpaqueLimit;
  // The frame as it stood before this half of the glass, for a lens whose own
  // relief bends what is seen through it: see _behindGlass.
  uniform highp sampler2D uBehind;
  uniform vec2 uBend;         // how far a unit of slope carries, at unit depth
  uniform int uHighlight;     // material group to pick out, or -1
  uniform int uSelected;      // part picked with the mouse, or -1

  out vec4 fragColour;
${ENVIRONMENT}
${SHADOW_LOOKUP}

  const float PI = 3.141592653589793;


  // Distinct hues per material index without a lookup table.
  vec3 indexColour(float id) {
    float hue = fract(id * 0.6180339887);
    vec3 k = vec3(3.0, 2.0, 1.0);
    vec3 p = abs(fract(vec3(hue) + k / 3.0) * 6.0 - 3.0);
    vec3 rgb = clamp(p - 1.0, 0.0, 1.0);
    float sat = 0.55 + 0.25 * fract(id * 0.7548776662);
    return mix(vec3(0.85), rgb, sat);
  }

  /* Trowbridge-Reitz (GGX) normal distribution. */
  float distributionGgx(float noh, float a) {
    float a2 = a * a;
    float d = noh * noh * (a2 - 1.0) + 1.0;
    return a2 / max(PI * d * d, 1e-7);
  }

  /* Height-correlated Smith visibility, the fast approximation. */
  float visibilitySmith(float nov, float nol, float a) {
    float l = nol * (nov * (1.0 - a) + a);
    float v = nov * (nol * (1.0 - a) + a);
    return 0.5 / max(l + v, 1e-5);
  }

  vec3 fresnelSchlick(vec3 f0, float u) {
    return f0 + (1.0 - f0) * pow(1.0 - u, 5.0);
  }

  /* The same term with the two numbers a game's material spends on it.
   *
   * Schlick's is one shape — a base rising to a mirror over a fifth power —
   * and a kn5 writes both of those loose: fresnelEXP is how fast the
   * reflection comes up as the surface turns away, and fresnelMaxLevel is
   * how far it is let get. Reading only the base is reading the smallest of
   * the three: a Jaguar's paint states nought, half and a quarter, which is a
   * body reflecting a quarter of what is around it everywhere but dead
   * head-on — and taken as a base alone it is a matte panel.
   *
   * The ceiling holds in the other direction just as often. The median
   * across the 3427 materials to hand is 0.1, so what a fifth power does at a
   * grazing angle — rise to a mirror — is the thing most of them spent a
   * number saying they do not do.
   */
  vec3 fresnelStated(vec3 f0, float u, float power, float ceiling) {
    // An exponent of nought is the rise at its full height from every angle,
    // which 626 of the materials to hand ask for and pow() will not answer.
    float rise = power <= 0.0 ? 1.0 : pow(1.0 - u, power);
    return min(f0 + (1.0 - f0) * rise, vec3(ceiling));
  }

  /* The frame a tangent-space map is written in, worked out here rather than
   * stored on the mesh.
   *
   * A normal map is written against the surface's own axes — U to the right, V
   * up, the normal out — and turning one back into a world direction needs
   * those axes. A mesh usually does not carry them, and a .max never does, so
   * they are recovered from how the position and the texture coordinate change
   * across neighbouring pixels: two vectors along the surface and two along
   * the map, which is enough to solve for the frame. Degenerate where a
   * triangle has no area in one of the two, which is what the guard is for.
   */
  mat3 surfaceFrame(vec3 n, vec3 position, vec2 uv) {
    vec3 dpx = dFdx(position);
    vec3 dpy = dFdy(position);
    vec2 duvx = dFdx(uv);
    vec2 duvy = dFdy(uv);
    vec3 perpY = cross(dpy, n);
    vec3 perpX = cross(n, dpx);
    vec3 tangent = perpY * duvx.x + perpX * duvy.x;
    vec3 bitangent = perpY * duvx.y + perpX * duvy.y;
    float longest = max(dot(tangent, tangent), dot(bitangent, bitangent));
    if (longest < 1e-16) return mat3(1.0);
    return mat3(tangent * inversesqrt(longest), bitangent * inversesqrt(longest), n);
  }

  /* A coordinate held to the picture, where the file says it does not repeat.
   *
   * The array every picture is a layer of has one sampler across all of them
   * and it has to repeat, so a texture the file clamped is clamped here, on
   * the coordinate. Half a texel inside the edge rather than exactly on it:
   * the array still wraps underneath, and a coordinate landing on 1 would
   * otherwise take half its colour off the far side of the picture.
   */
  vec2 heldToEdge(vec2 uv, vec2 held, vec2 size) {
    vec2 inset = 0.5 / max(size, vec2(1.0));
    return mix(uv, clamp(uv, inset, 1.0 - inset), held);
  }

  /* Karis' analytic fit for the split-sum environment BRDF. */
  vec3 environmentBrdf(vec3 f0, float roughness, float nov) {
    const vec4 c0 = vec4(-1.0, -0.0275, -0.572, 0.022);
    const vec4 c1 = vec4(1.0, 0.0425, 1.04, -0.04);
    vec4 r = roughness * c0 + c1;
    float a004 = min(r.x * r.x, exp2(-9.28 * nov)) * r.x + r.y;
    vec2 ab = vec2(-1.04, 1.04) * a004 + r.zw;
    return f0 * ab.x + ab.y;
  }

  void main() {
    // Flat-shade from screen-space derivatives when a normal is degenerate,
    // so meshes without usable normals still read as solid.
    vec3 normal = normalize(vNormal);
    if (!all(lessThan(abs(normal), vec3(1e3))) || dot(normal, normal) < 0.5) {
      normal = normalize(cross(dFdx(vViewPosition), dFdy(vViewPosition)));
    }
    if (!gl_FrontFacing) normal = -normal;
    // The surface before its own relief, which is what a lens bends light by
    // the difference from. The two are one wherever no map shapes it.
    vec3 sheet = normal;
    // The material index is a whole number carried in a float attribute.
    int slot = clamp(int(vMaterial + 0.5), 0, max(uPaletteSize - 1, 0));

    /* Where on its pictures this surface is read.
     *
     * A file may address a map through coordinates that are not the map's
     * own: a Sketchfab car's body carries UVs running 0 to 20 across an
     * atlas its paint occupies a twentieth of, with the scale that brings
     * them back stated beside the picture. Read without it the atlas tiles
     * twenty times over the panel and the car comes up in noise.
     *
     * One placement per material, applied wherever the surface is sampled, so
     * a map and the relief that goes with it stay on the same texels. Row 11
     * is a scale and an offset; a material that states none carries the
     * identity and reads exactly as it did.
     */
    vec2 uv = vUv;
    /* And whether that coordinate is allowed off the picture, per axis.
     *
     * The maps a material binds are held to it where the file said so; the
     * grain tiled over the surface is not, since that repeats by definition
     * and reads a picture of its own. */
    vec2 held = vec2(0.0);
    if (uPaletteSize > 0) {
      vec4 placed = texelFetch(uPalette, ivec2(slot, 11), 0);
      uv = vUv * placed.xy + placed.zw;
      held = texelFetch(uPalette, ivec2(slot, 12), 0).gb;
    }

    /* What the surface is shaped like between its own vertices.
     *
     * The fourth row says which map, how strongly, and which of the two kinds
     * it is. A normal map states the direction outright, three channels for
     * three components. A bump map states a height and the direction is its
     * slope, taken from the neighbouring texels — which is why it is sampled
     * four more times rather than once.
     *
     * This happens before anything is shaded and before the normal preview, so
     * what lights the surface and what is drawn as its normal are the same
     * thing.
     */
    /* How many times each of this surface's two pictures is tiled across it.
     *
     * One apiece for every material but the ones whose shader states them
     * apart, so this changes nothing anywhere else. Read whichever way the
     * switch is set would be wrong: the multipliers are the game's own reading
     * of the surface, and the approximation has no second scale to put them
     * on. */
    vec2 tiling = vec2(1.0);
    if (uShaders == 1 && uPaletteSize > 0
      && texelFetch(uPalette, ivec2(slot, 9), 0).a > 0.5) {
      tiling = texelFetch(uPalette, ivec2(slot, 10), 0).rg;
    }

    if (uPaletteSize > 0 && uUseTextures == 1) {
      vec4 relief = texelFetch(uPalette, ivec2(slot, 3), 0);
      int bumpLayer = int(relief.r + 0.5) - 1;
      // Flat until something shapes it, so a surface carrying only the grain's
      // relief and no map of its own still gets one.
      vec3 tangentNormal = vec3(0.0, 0.0, 1.0);
      bool shaped = false;
      if (bumpLayer >= 0) {
        vec3 uvw = vec3(heldToEdge(uv * tiling.y, held,
          vec2(textureSize(uBump, 0).xy)), float(bumpLayer));
        shaped = true;
        if (relief.b > 0.5) {
          tangentNormal = texture(uBump, uvw).xyz * 2.0 - 1.0;
          tangentNormal.xy *= relief.g;
        } else {
          // Central differences, a texel either side. The height is the red
          // channel: a bump map is grey, and where it is not, red is the
          // channel every convention agrees on.
          float left = textureOffset(uBump, uvw, ivec2(-1, 0)).r;
          float right = textureOffset(uBump, uvw, ivec2(1, 0)).r;
          float down = textureOffset(uBump, uvw, ivec2(0, -1)).r;
          float up = textureOffset(uBump, uvw, ivec2(0, 1)).r;
          tangentNormal = vec3((left - right) * relief.g, (down - up) * relief.g, 1.0);
        }
      }
      /* And the relief that goes with the grain, tiled the same number of
       * times across the surface.
       *
       * A grain is two maps: what colour the surface is at that scale and what
       * shape it is. Every one of the 575 materials to hand that binds the
       * second binds the first as well, and three of them are the same file —
       * so it is a picture of the leather rather than of the panel, and
       * without it the leather is a photograph of leather on something flat.
       *
       * The two slopes add, which is the cheapest of the ways of putting two
       * tangent normals together and the one that keeps the coarse shape: the
       * panel still turns the way it turned and the grain rides on it. */
      vec4 grain = texelFetch(uPalette, ivec2(slot, 5), 0);
      vec4 fine = texelFetch(uPalette, ivec2(slot, 8), 0);
      int fineLayer = int(fine.r + 0.5) - 1;
      if (fineLayer >= 0 && fine.g > 0.0) {
        vec3 fineNormal = texture(uNormalDetail,
          vec3(uv * max(grain.g, 1e-4), float(fineLayer))).xyz * 2.0 - 1.0;
        tangentNormal = vec3(tangentNormal.xy + fineNormal.xy * fine.g, tangentNormal.z);
        shaped = true;
      }
      if (shaped && dot(tangentNormal, tangentNormal) > 1e-8) {
        mat3 frame = surfaceFrame(normal, vViewPosition, uv);
        normal = normalize(frame * normalize(tangentNormal));
      }
    }

    if (uMode == 3) {
      fragColour = vec4(normal * 0.5 + 0.5, 1.0);
      return;
    }

    vec3 albedo;
    vec3 f0 = vec3(0.04);       // a plain dielectric, unless the file says more
    float roughness = 0.55;
    float opacity = 1.0;
    /* And how much of the light the surface says it passes, kept apart from
     * how much of the surface is there at all. Folded into the opacity above,
     * which is where the two do have to be one number; wanted whole further
     * down, where a colour that everything comes through is a filter. */
    float passes = 0.0;
    int group = -1;
    // A clear coat: a sharp mirror laid over whatever the surface otherwise
    // is. Zero for everything that has none, which is most things.
    float coatF0 = 0.0;
    float coatRoughness = 0.05;
    /* How the file asked to be blended: 0 opaque, 1 blended by the alpha of
     * its own colour texture, 2 cut out against it.
     *
     * An opacity factor is not the only place transparency lives, and on a
     * racing game's cars it is not where any of it lives: a windscreen states
     * no factor at all and keeps its 26% in the alpha channel of the picture
     * it wears, a badge keeps its outline there, and a tail lamp its tint.
     * Read as a factor alone every one of them is a solid panel. */
    int alphaMode = 0;
    float alphaCutoff = 0.0;
    // The third row holds opacity and which material group this slot belongs
    // to; the group is wanted in every shading mode, for the highlight.
    vec4 extra = vec4(0.0, -1.0, 0.0, 0.0);
    if (uPaletteSize > 0) {
      extra = texelFetch(uPalette, ivec2(slot, 2), 0);
      opacity = clamp(extra.r, 0.0, 1.0);
      group = int(extra.g + 0.5);
      vec4 over = texelFetch(uPalette, ivec2(slot, 4), 0);
      coatF0 = clamp(over.r, 0.0, 1.0);
      coatRoughness = clamp(over.g, 0.05, 1.0);
      alphaMode = int(over.b + 0.5);
      alphaCutoff = over.a;
      passes = clamp(texelFetch(uPalette, ivec2(slot, 12), 0).r, 0.0, 1.0);
    }
    // How much of a colour a lamp lens is, which is how much of a filter it
    // is. Not the same as the tint flag below, which says whether a
    // material colour is read through its picture.
    float lensFilter = 0.0;
    if (uMode == 0 && uPaletteSize > 0) {
      vec4 entry = texelFetch(uPalette, ivec2(slot, 0), 0);
      vec4 finish = texelFetch(uPalette, ivec2(slot, 1), 0);
      roughness = clamp(finish.a, 0.05, 1.0);
      /* How much of this surface is a conductor, and the two halves the
       * palette has already been split into by it, put back together.
       *
       * The split is undone here and done again at the bottom, once the
       * picture has been read, because what a metal reflects is its own base
       * colour — and where that colour is a picture, the flat one beside it is
       * not it. A Honda Civic states a metalness between 0.2 and 0.66 on its
       * grilles, its interior, its wheels and its calipers, and leaves
       * its base colour factor white because the colour is in the texture: split on
       * the flat colour alone, all twelve reflect plain white, the map reaches
       * only the diffuse half, and the car comes out as pale plastic with its
       * base colour gone.
       */
      float conductor = clamp(extra.a, 0.0, 1.0);
      albedo = conductor >= 0.999 ? finish.rgb
        : min(entry.rgb / max(1.0 - conductor, 1e-3), vec3(1.0));
      // And what it returns with none of that colour in it: the 4% a
      // dielectric reflects, unless the file stated another.
      f0 = conductor >= 0.999 ? vec3(0.04)
        : max((finish.rgb - albedo * conductor) / max(1.0 - conductor, 1e-3),
              vec3(0.0));
      /* Or the same surface as the game states it, where the switch is on and
       * this material came from a file that states one.
       *
       * A kn5 states no metalness. The reader infers one from how much the
       * surface reflects facing you — no dielectric reflects more than about
       * 17% and no conductor less than half — and splits the colour between a
       * diffuse and a conductor's reflectance on the strength of it. That
       * inference is the approximation this switch turns off: with it off
       * there is no conductor and no split, the albedo is the whole of the
       * light the surface takes, and the reflection is the Fresnel the file
       * stated rather than one held under what a dielectric is allowed.
       *
       * Substituted here rather than at the end because what follows is the
       * picture, the grain and the lens multiplying into the albedo, and the
       * game reads its picture through this number exactly as it does the
       * other. */
      vec4 game = texelFetch(uPalette, ivec2(slot, 9), 0);
      if (uShaders == 1 && game.a > 0.5) {
        /* What the split produced is kept rather than thrown away.
         *
         * A skin's paint and a colour set by hand have already multiplied into
         * this albedo — the paint is the file's own weight times what the skin
         * says, which is how a car wears a livery — so substituting the file's
         * weight here would unpaint every car the moment the switch went on.
         * It is already the colour before the split, undone above, so both
         * survive.
         *
         * Where the split took the whole of the diffuse — a material read as a
         * pure conductor — there was nothing to undo, and the file's own
         * weight is what it was. A paint is already lost on such a material
         * before this, since it was multiplied by the same nought. */
        albedo = conductor >= 0.999 ? vec3(game.r) : albedo;
        f0 = vec3(game.g);
        // And no conductor and no split at all: the reflection is the Fresnel
        // the file stated rather than one a metalness produced.
        conductor = 0.0;
      }
      // The alpha of the first row carries this material's texture layer,
      // offset by one so that zero means "no texture".
      int layer = int(entry.a + 0.5) - 1;
      // Whether the colour tints the texture or the texture replaces it.
      bool tinted = texelFetch(uPalette, ivec2(slot, 3), 0).a > 0.5;
      if (uUseTextures == 1 && layer >= 0) {
        // A bound diffuse texture replaces the flat colour, as most DCC tools
        // and viewers treat it — unless the material says the colour is a tint
        // to be multiplied through it, which is how a car's paint is stated.
        // The sampler is sRGB, so this is already linear.
        vec4 painted = texture(uTextures, vec3(heldToEdge(uv * tiling.x, held,
          vec2(textureSize(uTextures, 0).xy)), float(layer)));
        albedo = tinted ? painted.rgb * albedo : painted.rgb;
        /* …and its fourth channel is how much of the surface is there, for a
         * material that said that is where its transparency lives.
         *
         * Cut out at or below the threshold rather than under it: a file that
         * states a threshold of zero means "drop what is not there at all",
         * and taken strictly that would keep every hole in a grille. One
         * eight-bit step is the floor, because the sampler filters between
         * mip levels and a badge's transparent surround comes back a hair
         * above zero a level or two down — kept, it draws as a solid box
         * around the badge, since a cut-out surface is opaque wherever it is
         * drawn at all. */
        if (alphaMode == 2 && painted.a <= max(alphaCutoff, 1.0 / 255.0)) discard;
        if (alphaMode == 1) opacity *= painted.a;

        /* The grain tiled over it, where the material wears one.
         *
         * A game's interior is one atlas of flat panels with the leather, the
         * carpet and the carbon laid over them — tiled sixty or a hundred
         * times across, so the picture underneath is the shape and the grain
         * is the surface.
         *
         * Taken as neutral at its own average, since the file says how many
         * times to tile it and not how much of it to mix in. The two readings
         * are far apart: a Mercedes E63's paint wears a grain averaging 0.24,
         * so multiplied straight its white body comes out graphite. This way
         * the colour a car was authored stays where it was, and what arrives
         * is the grain and the cast of the picture. */
        vec4 grain = texelFetch(uPalette, ivec2(slot, 5), 0);
        int detailLayer = int(grain.r + 0.5) - 1;
        if (detailLayer >= 0) {
          vec3 tiled = texture(uDetail,
            vec3(uv * max(grain.g, 1e-4), float(detailLayer))).rgb;
          albedo *= clamp(tiled * grain.b, 0.0, 4.0);
        }
      }
      /* The lens this part is, where the car's lighting says it is one.
       *
       * A lamp's glass is the same colourless picture as every other lamp's on
       * the car; what makes one amber and another yellow is stated beside the
       * model, per mesh. So it tints what the surface lets through rather than
       * replacing it — a yellow lens over a grey reflector, which is what a
       * lamp is. */
      if (uPartCount > 0) {
        vec4 lens = texelFetch(uParts, ivec2(vPart, 1), 0);
        if (lens.a > 0.5) {
          /* How much of a colour of its own the lens is, which is the whole of
           * what this turns on. A tint stated white or grey is a darkening of
           * the glass that is there — so it multiplies, and white changes
           * nothing. A tint stated amber is the lens: the picture under it is
           * one flat grey square shared by every lamp on the car and carries
           * nothing to keep, so the colour stands in its place. */
          lensFilter = max(lens.r, max(lens.g, lens.b))
            - min(lens.r, min(lens.g, lens.b));
          albedo = mix(albedo * lens.rgb, lens.rgb, lensFilter);
        }
      }

      /* A metallic-roughness map, where the material has one: it says the
       * metalness is different at every texel rather than one for the whole
       * material. Without this a tyre whose file leaves metallicFactor out
       * takes glTF's default of 1 and draws as a white mirror. */
      int finishLayer = int(extra.b + 0.5) - 1;
      float metalness = conductor;
      if (uUseTextures == 1 && finishLayer >= 0) {
        // glTF keeps roughness in green and metalness in blue, each of them
        // multiplying the factor stated beside it.
        vec3 mr = texture(uFinish, vec3(heldToEdge(uv, held,
          vec2(textureSize(uFinish, 0).xy)), float(finishLayer))).rgb;
        metalness = clamp(conductor * mr.b, 0.0, 1.0);
        roughness = clamp(roughness * mr.g, 0.05, 1.0);
      }
      /* And the split, once, on the colour this pixel actually is — the
       * picture, the grain over it and the lens through it, all of which are
       * the base colour as much as the flat number they multiplied.
       *
       * What a metal reflects is that colour; what is left of the light after
       * it is what the diffuse takes. Done here rather than on the palette so
       * that a picture reaches the reflection and not only the diffuse. */
      f0 = mix(f0, albedo, metalness);
      albedo *= 1.0 - metalness;
    } else if (uMode == 1) {
      albedo = indexColour(vMaterial);
      opacity = 1.0;
      alphaMode = 0;
    } else {
      albedo = uClayColour;
      opacity = 1.0;
      alphaMode = 0;
    }

    // Picking a material out of the list marks where it is on the model.
    bool marked = uHighlight >= 0 && group == uHighlight;
    if (marked) albedo = mix(albedo, vec3(1.0, 0.42, 0.05), 0.85);
    /* A part chosen with the mouse is drawn round rather than coloured over,
     * so what was picked is still the colour it was. The line round it is a
     * pass of its own — see OUTLINE_FRAGMENT — and nothing about it is done
     * here. */

    /* Each pass takes the half of the scene it is set up to draw.
     *
     * Which half a triangle belongs to is a property of its material and not
     * of the pixel: a windscreen whose alpha comes out of a texture is see-
     * through wherever that texture is, and drawing the sheet in the solid
     * pass where it happens to be opaque would lay down depth the glass behind
     * it then fails against. Cut-out materials stay solid — a grille with its
     * holes dropped is opaque everywhere it is drawn at all. */
    bool blended = opacity < uOpaqueLimit || alphaMode == 1;
    if (blended != (uPass == 1)) discard;

    vec3 viewDir = normalize(-vViewPosition);
    // Lighting happens in world space so the environment does not swing around
    // with the camera; only the two directions need rotating.
    vec3 n = normalize(uViewToWorld * normal);
    vec3 v = normalize(uViewToWorld * viewDir);
    /* Turned to face whoever is looking at it, where it was facing away.
     *
     * A surface drawn from behind its own normal has nowhere to go in what
     * follows: the angle to the eye is past a right angle, and clamped back
     * to something a cosine will take it becomes exactly grazing — which is
     * the one place a Fresnel term goes to a mirror. So the surface reflects
     * the whole room whatever colour it was, and a car comes out a wash of
     * grey with its paint nowhere in it.
     *
     * Which happens to a whole model at a time. A converted scan states its
     * normals the other way round from its winding and every triangle on it
     * is drawn from behind — a Smart Roadster off one of the file converters
     * draws every one of its 28 colours as the same pale grey, its near-black
     * tyres included, and comes back the colours it states once its normals
     * are turned round.
     *
     * Flipping is what a renderer does with a surface it draws from both
     * sides, which this one does — it never culls a back face. And it costs
     * nothing where the normals are right: a front-facing surface is already
     * facing the eye, so there is nothing to turn.
     */
    if (dot(n, v) < 0.0) n = -n;
    vec3 r = reflect(-v, n);
    float nov = clamp(dot(n, v), 1e-4, 1.0);
    float a = max(roughness * roughness, 1e-3);

    // Specular takes its energy from the surface, so diffuse gives some up.
    /* And crushed toward how little of its own colour a material states,
     * where that colour is not a colour at all. A lens you can see a colour
     * in is a lens you cannot see through, and how saturated it is says
     * that: a tail lamp's saturated red is a filter and stays itself
     * however little of the surface states it covers, the same red a
     * BMW's rear glass states at a quarter alpha and is read at full
     * strength here rather than crushed toward pink. A clear or a
     * near-white surface has nothing of the kind to lose — its own colour
     * was never the point — and is let crush toward its stated coverage
     * instead, the way real glass does rather than a stained one: left at
     * full strength regardless, a windscreen's near-white base comes back a
     * wash of pale paint laid over whatever sits behind it, which, on top
     * of this reader's own reflectance-boosted coverage, reads as a coat of
     * frost rather than a sheet of glass. Squared rather than read as it
     * stands, so only a colour worth calling one keeps its full strength —
     * a windscreen's faint cast is not one. An opaque surface states an
     * opacity of one and loses nothing here either way; the reflection
     * below is left alone throughout, since what little of a windscreen
     * there is still reflects the room at full strength. */
    float value = max(max(albedo.r, albedo.g), albedo.b);
    float chroma = value - min(min(albedo.r, albedo.g), albedo.b);
    float saturation = chroma / max(value, 1e-4);
    vec3 diffuseColour = albedo * (1.0 - max(max(f0.r, f0.g), f0.b))
      * mix(opacity, 1.0, saturation * saturation);

    // One sun.
    vec3 l = SUN_DIR;
    vec3 h = normalize(l + v);
    float nol = max(dot(n, l), 0.0);
    float noh = max(dot(n, h), 0.0);
    float voh = max(dot(v, h), 0.0);
    /* What the coat reflects, and so what it keeps from reaching the paint
     * under it. A clear coat is a second, sharper surface: light bounces off
     * it first, and only what it lets through — one minus its Fresnel — meets
     * the base at all. Left out, a car's paint is whatever its base coat
     * alone is, which for a V-Ray body is dark satin and reads as plastic. */
    float coatA = max(coatRoughness * coatRoughness, 1e-3);
    float coatFacing = coatF0 > 0.0 ? fresnelSchlick(vec3(coatF0), nov).r : 0.0;
    float under = 1.0 - coatFacing;

    /* How much of the sun's highlight this surface takes.
     *
     * A game's material states it outright and most other files do not, so a
     * material that says nothing takes all of it. It weighs the sun's
     * highlight alone: what the surface returns of the world around it is a
     * Fresnel term and is stated separately, so chrome told to take no
     * highlight is still chrome. */
    float sunSpecular = uPaletteSize > 0 && uMode == 0
      ? texelFetch(uPalette, ivec2(slot, 5), 0).a : 1.0;

    /* And the same thing again per texel, where the game states one and the
     * switch is on.
     *
     * txMaps is bound by 201 of the 528 materials across the cars to hand —
     * every ksPerPixelMultiMap, which is what a car's body wears — and it is
     * what keeps a badge, a shut line and a chrome strip from taking the same
     * highlight as the panel around them. Stated for the whole material
     * instead, a body is one uniform gloss and the trim on it disappears.
     *
     * Red is the level and green is a multiplier over it. That is what the
     * pixels say rather than what the name suggests: over the 221 decoded by
     * tools/maps_channels.js, red varies on 175 and sits at an arbitrary
     * constant when it does not, which is a level; green is flat on 142 and
     * 133 of those are flat at exactly 1, which is what a multiplier's default
     * looks like and not what an unused channel looks like. Blue is red again
     * — a correlation of 0.994, identical on 175 of 178 — because the map is
     * authored grey, and alpha is flat on 214 at exactly 1 or exactly 0, which
     * is what the two block formats give a channel nobody wrote.
     *
     * So blue and alpha are deliberately not read. Taken as glTF packs a
     * metallic-roughness map they would be a metalness out of the red channel
     * again, which would make chrome of every panel wearing a bright mask. */
    if (uShaders == 1 && uUseTextures == 1 && uMode == 0 && uPaletteSize > 0) {
      vec4 finishRow = texelFetch(uPalette, ivec2(slot, 9), 0);
      int acMapsLayer = int(finishRow.b + 0.5) - 1;
      if (acMapsLayer >= 0) {
        vec2 maps = texture(uAcMaps, vec3(heldToEdge(uv, held,
          vec2(textureSize(uAcMaps, 0).xy)), float(acMapsLayer))).rg;
        sunSpecular *= maps.r;
        /* The green multiplies the exponent the material states, and this
         * renderer works in a roughness. The two meet through the fourth root
         * — a roughness is (2 / (n + 2)) to the quarter — so multiplying the
         * exponent is dividing the roughness by the same multiplier's fourth
         * root, and a texel left at 1 comes through unchanged. */
        roughness = clamp(roughness / max(pow(max(maps.g, 1e-3), 0.25), 1e-3),
          0.05, 1.0);
      }
    }

    /* And the shape of what this surface returns of the world around it: how
     * fast it comes up as the surface turns away, and how far it is let get.
     * A file that stated neither is the plain Schlick, which is what the two
     * defaults are. */
    vec2 shape = vec2(${SCHLICK_POWER}.0, 1.0);
    /* How tight this surface answers a light with. A game writes it apart
     * from how rough the surface is — a car's paint answers the sun with a
     * sharper highlight than the roughness it shows the room — and where it
     * says nothing the roughness is what it answers with. */
    float lightA = a;
    bool additive = false;
    if (uPaletteSize > 0 && uMode == 0) {
      vec4 answer = texelFetch(uPalette, ivec2(slot, 6), 0);
      shape = answer.rg;
      if (answer.b > 0.0) lightA = max(answer.b * answer.b, 1e-3);
      additive = answer.a > 0.5;
    }

    vec3 direct = vec3(0.0);
    // The part of the sun this surface returns rather than takes up, which a
    // lens keeps whole however little of it there is to hide anything.
    vec3 glint = vec3(0.0);
    if (nol > 0.0) {
      vec3 specular = fresnelStated(f0, voh, shape.x, shape.y)
        * (distributionGgx(noh, lightA) * visibilitySmith(nov, nol, lightA) * sunSpecular);
      vec3 beneath = (diffuseColour / PI + specular) * under;
      glint = specular * under;
      if (coatF0 > 0.0) {
        float coatSpec = fresnelSchlick(vec3(coatF0), voh).r
          * (distributionGgx(noh, coatA) * visibilitySmith(nov, nol, coatA));
        beneath += vec3(coatSpec);
        glint += vec3(coatSpec);
      }
      // Whatever the model puts between this point and the sun.
      float shadow = sunlight(vWorld, 1.0 - nol);
      direct = beneath * SUN_COLOUR * nol * shadow;
      glint *= SUN_COLOUR * nol * shadow;
    }

    /* And the car's own lamps, as lights rather than as surfaces.
     *
     * [LIGHT_EXTRA_*] is a lamp written as where it is, which way it points,
     * how far it reaches and how tight its cone. 20 of the cars to hand carry
     * them — a cabin light over the seats, a boot light, the pool a headlamp
     * throws — and the positions are the model's own, so they go through the
     * same matrix the model does and follow it when an axis is flipped.
     *
     * Falls off as the inverse square, faded to nothing at the range the file
     * states so a lamp lights its own corner of the car rather than all of
     * it. No shadows: the map this draws with is the sun's, and a light in the
     * cabin would need its own. */
    for (int i = 0; i < uLightCount; i++) {
      vec4 place = texelFetch(uLights, ivec2(i, 0), 0);
      vec4 tint = texelFetch(uLights, ivec2(i, 1), 0);
      vec4 aim = texelFetch(uLights, ivec2(i, 2), 0);
      vec3 at = (uModel * vec4(place.xyz, 1.0)).xyz;
      vec3 toward = at - vWorld;
      float far = length(toward);
      if (far > place.w) continue;
      vec3 ld = toward / max(far, 1e-4);
      float lambert = max(dot(n, ld), 0.0);
      if (lambert <= 0.0) continue;
      // Inverse square, and out at the stated range rather than trailing on.
      float reach = 1.0 - far / place.w;
      float fall = reach * reach / (1.0 + far * far);
      if (tint.w > -1.0) {
        // A cone, softened over the sharpness the file states.
        vec3 way = normalize((uModel * vec4(aim.xyz, 0.0)).xyz);
        float within = dot(-ld, way);
        fall *= smoothstep(tint.w, mix(1.0, tint.w, 1.0 - aim.w * 0.9), within);
      }
      if (fall <= 0.0) continue;
      vec3 lh = normalize(ld + v);
      float lnoh = max(dot(n, lh), 0.0);
      float lvoh = max(dot(v, lh), 0.0);
      vec3 lspec = fresnelStated(f0, lvoh, shape.x, shape.y)
        * (distributionGgx(lnoh, lightA) * visibilitySmith(nov, lambert, lightA) * sunSpecular);
      direct += (diffuseColour / PI + lspec) * under * tint.rgb * lambert * fall;
    }
    /* The environment, which is what makes a curved surface read as a surface
     * — and on car paint is the whole of what makes it read as paint.
     *
     * The split-sum fit integrates a Schlick over the lobe, so what is handed
     * to it is this surface's own Fresnel already evaluated at this angle
     * rather than its head-on base. For a material that stated nothing the
     * two are the same reading; for one that stated a broad rise held under a
     * low ceiling they are a body reflecting the room against a matte panel. */
    vec3 reflectance = environmentBrdf(
      fresnelStated(f0, nov, shape.x, shape.y), roughness, nov);
    vec3 sheen = environmentSpecular(r, roughness) * reflectance * under;
    vec3 ambient = diffuseColour * environmentIrradiance(n) * under + sheen;
    vec3 coatReflectance = vec3(0.0);
    if (coatF0 > 0.0) {
      coatReflectance = environmentBrdf(vec3(coatF0), coatRoughness, nov);
      vec3 coatSheen = environmentSpecular(r, coatRoughness) * coatReflectance;
      ambient += coatSheen;
      sheen += coatSheen;
    }

    /* What a sheet of glass hides is what it lets through plus what it
     * reflects, and at a grazing angle it reflects nearly everything — which
     * is why a windscreen goes opaque as it turns away from you.
     *
     * And a lens you can see a colour in is a lens you cannot see through. A
     * tint is a filter: what makes it amber is that it stops everything but
     * the amber, so the more of a colour it is the less of what stands behind
     * it comes past. How saturated it is says that and how dark it is does not
     * — a headlight's plain quarter grey is a darkening, not a filter, and it
     * stays as clear as it was. */
    float mirrored = clamp(dot(reflectance * under + coatReflectance,
                               vec3(0.2126, 0.7152, 0.0722)), 0.0, 1.0);
    /* Squared rather than taken as it stands. Schlick's fifth power is
     * already most of the way up by the moderate three-quarter angle a car is
     * usually seen from — a side window's own reflectance reads past 0.3
     * there, which read straight into coverage doubles a stated quarter
     * alpha into something looking half-silvered rather than a shade darker.
     * Squaring leaves the two ends where they were, nought and a mirror, and
     * pulls down everything between them far more than it pulls down what
     * was already close to a mirror — so a windscreen still goes opaque
     * turning away from you, and a window looked at square-on does not. */
    /* And a car's lighting config is not the only thing that states one. A
     * Sketchfab export writes a tail lamp's lens as a material of its own —
     * the Carrera GT's C1_Vidiro_Rojo is a saturated red under a quarter
     * alpha and full transmission — and those two folded into how much it
     * hides come to nought, so the lamp is drawn by what it reflects and its
     * red never reaches the screen at all. Full transmission is the statement
     * that everything comes through, and what comes through a red filter is
     * red: a surface saying so is read as the lens it is, by the same measure
     * the config's tint is read by and scaled by how much it says it passes.
     *
     * Which leaves everything that is not a lens where it was: a windscreen's
     * grey and a black glass's faint cast carry no chroma of their own, a
     * decal blended out of the alpha of its own picture states no transmission
     * and never enters this, and a solid surface's coverage is one already. */
    float coverage = clamp(opacity + (1.0 - opacity)
      * max(mirrored * mirrored, max(lensFilter, chroma * passes)), 0.0, 1.0);

    /* What this surface gives off on its own, which nothing about the room
     * changes: a lit dial is as lit in shadow as in the sun, and that is the
     * whole of what makes it read as lit rather than as pale paint.
     *
     * The colour and the picture are two different materials rather than two
     * halves of one — 29 of the cars' materials state a colour and bind no
     * map, 89 bind a map and state no colour, and none does both — so the two
     * multiply and whichever is absent stands at one. */
    vec3 glow = vec3(0.0);
    if (uPaletteSize > 0 && uMode == 0) {
      vec4 given = texelFetch(uPalette, ivec2(slot, 7), 0);
      glow = max(given.rgb, vec3(0.0));
      int glowLayer = int(given.a + 0.5) - 1;
      if (uUseTextures == 1 && glowLayer >= 0 && glow != vec3(0.0)) {
        glow *= texture(uGlow, vec3(heldToEdge(uv, held,
          vec2(textureSize(uGlow, 0).xy)), float(glowLayer))).rgb;
      }
    }

    /* And what this part gives off as a lamp of the car's own.
     *
     * A car's lighting config names meshes rather than materials: one lamp
     * housing wears the same red plastic as the next and they are told to
     * light up differently, so this is a part's own and sits beside its lens
     * rather than in the palette. 56 of the 135 cars to hand carry these, and
     * they are the whole of what makes a lamp read as a lamp rather than as
     * red plastic.
     *
     * Two colours, and the switch chooses: what it is with the lights on, and
     * what it sits at with them off — a tail lamp is a dull red unlit and a
     * bright one lit. */
    if (uPartCount > 0 && uMode == 0) {
      vec4 lamp = texelFetch(uParts, ivec2(vPart, uLightsOn == 1 ? 2 : 3), 0);
      glow += max(lamp.rgb, vec3(0.0));
    }
    // A marked material glows a little, so it reads even where it is in shadow.
    vec3 lit = direct + ambient + glow
      + (marked ? vec3(0.35, 0.12, 0.01) : vec3(0.0));
    /* Premultiplied, which is what lets a surface choose. The blend is
     * one-minus-source-alpha over a colour already multiplied by its own
     * coverage, so a material that covers what is behind it comes out exactly
     * where it did — and one the file calls additive writes no coverage at
     * all and is added to what is behind instead of standing in front of it.
     * That is what a lamp's glow is: light on top of the thing it lies on. */
    float wrote = marked ? 1.0 : coverage;
    vec3 shaded = encodeSrgb(toneMap(lit));

    vec3 out3 = shaded * wrote;

    /* A clear lens, which is a shape and not a colour.
     *
     * A headlight's glass states full transmission and a white base, so what
     * it hides is nought and what it reflects is a few hundredths — squared
     * above to keep a windscreen from half-silvering, and then weighing the
     * very reflection it came from. That is right for a flat sheet, which is
     * mostly what stands behind it. But a lens is ribbed, and the ribs are the
     * whole of what makes one visible: each bends its own sliver of the
     * reflector aside, and drawn as a film the glass is not there at all — a
     * Renault 5 with its headlight glass deleted and the same car with it came
     * out two levels in 255 apart.
     *
     * So a surface that passes light and carries a relief is drawn as what it
     * bends, with what it reflects laid over that as a layer of its own at the
     * strength it was worked out at. The bend is taken from how far the map
     * turned the normal off the sheet: nought where the map is flat, so the
     * plain parts of a lens show what is straight behind them.
     *
     * A lens with a colour of its own already covers what is behind it by how
     * much of a colour that is, so an amber one keeps its amber: what is bent
     * is only ever the share that was going to show through. And a sheet with
     * no relief, which is every windscreen, never comes in here. */
    vec3 turned = normal - sheet;
    if (uPass == 1 && uBend.x > 0.0 && passes > 0.0 && !marked && !additive
      && uUseTextures == 1 && texelFetch(uPalette, ivec2(slot, 3), 0).r > 0.5) {
      vec2 frame = vec2(textureSize(uBehind, 0));
      vec2 here = gl_FragCoord.xy / frame;
      vec2 from = here - turned.xy * uBend / max(-vViewPosition.z, 1e-4);
      vec3 through = texture(uBehind, clamp(from, vec2(0.0), vec2(1.0))).rgb;
      vec3 straight = mix(through, shaded, coverage);
      vec3 mirror = encodeSrgb(toneMap((sheen + glint) / max(mirrored, 1e-3)));
      vec3 lens = mix(straight, mirror, mirrored);
      // What the file says it stops, it still stops: a surface letting half
      // the light through is half of each.
      out3 = mix(out3 + texture(uBehind, here).rgb * (1.0 - wrote), lens, passes);
      wrote = 1.0;
    }
    // Only in the pass that blends: the opaque one writes with blending off,
    // and a coverage of nought there would mean nothing at best.
    fragColour = vec4(out3, additive && !marked && uPass == 1 ? 0.0 : wrote);
  }`;

  /* ------------------------------------------------------------- matrices */

  function identity() {
    return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  }

  /** A symmetric box, for the sun's view of the scene. */
  function orthographic(radius, depth) {
    const near = 0.01;
    const out = new Float32Array(16);
    out[0] = 1 / radius;
    out[5] = 1 / radius;
    out[10] = -2 / (depth - near);
    out[14] = -(depth + near) / (depth - near);
    out[15] = 1;
    return out;
  }

  function perspective(fovY, aspect, near, far) {
    const f = 1 / Math.tan(fovY / 2);
    const out = new Float32Array(16);
    out[0] = f / aspect;
    out[5] = f;
    out[10] = (far + near) / (near - far);
    out[11] = -1;
    out[14] = (2 * far * near) / (near - far);
    return out;
  }

  function lookAt(eye, target, up) {
    const z = normalize([eye[0] - target[0], eye[1] - target[1], eye[2] - target[2]]);
    let x = normalize(cross(up, z));
    if (!isFinite(x[0]) || (x[0] === 0 && x[1] === 0 && x[2] === 0)) x = [1, 0, 0];
    const y = cross(z, x);
    const out = new Float32Array(16);
    out[0] = x[0]; out[4] = x[1]; out[8] = x[2];
    out[1] = y[0]; out[5] = y[1]; out[9] = y[2];
    out[2] = z[0]; out[6] = z[1]; out[10] = z[2];
    out[12] = -(x[0] * eye[0] + x[1] * eye[1] + x[2] * eye[2]);
    out[13] = -(y[0] * eye[0] + y[1] * eye[1] + y[2] * eye[2]);
    out[14] = -(z[0] * eye[0] + z[1] * eye[1] + z[2] * eye[2]);
    out[15] = 1;
    return out;
  }

  function multiply(a, b) {
    const out = new Float32Array(16);
    for (let c = 0; c < 4; c++) {
      for (let r = 0; r < 4; r++) {
        out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1]
          + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
      }
    }
    return out;
  }

  function cross(a, b) {
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  }

  function normalize(v) {
    const len = Math.hypot(v[0], v[1], v[2]);
    return len ? [v[0] / len, v[1] / len, v[2] / len] : [0, 0, 0];
  }

  /** Upper-left 3x3 of a matrix; adequate while the model matrix is a rotation,
   *  or a rotation with an axis mirrored — both are their own inverse
   *  transpose, which is what a normal is properly carried by. */
  function normalMatrix(m) {
    return new Float32Array([m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]]);
  }

  /** Inverse of a matrix from `perspective`, which is sparse enough to invert
   *  term by term. */
  function inversePerspective(p) {
    const out = new Float32Array(16);
    out[0] = 1 / p[0];
    out[5] = 1 / p[5];
    out[11] = 1 / p[14];
    out[14] = -1;
    out[15] = p[10] / p[14];
    return out;
  }

  /** The rotation that takes view space back to world space. A view matrix
   *  from `lookAt` is orthonormal, so its inverse is its transpose. */
  function viewToWorld(view) {
    return new Float32Array([
      view[0], view[4], view[8],
      view[1], view[5], view[9],
      view[2], view[6], view[10],
    ]);
  }

  /** Rotate Z-up geometry into the viewer's Y-up world: -90 degrees about X,
   *  so mesh +Z becomes world +Y and mesh +Y becomes world -Z.  Columns are
   *  the images of the basis vectors, this being column-major. */
  function zUpToYUp() {
    const m = identity();
    m[0] = 1; m[1] = 0; m[2] = 0;    // X -> X
    m[4] = 0; m[5] = 0; m[6] = -1;   // Y -> -Z
    m[8] = 0; m[9] = 1; m[10] = 0;   // Z -> Y
    return m;
  }

  /* --------------------------------------------------------------- viewer */

  class Viewer {
    constructor(canvas) {
      this.canvas = canvas;
      this.gl = canvas.getContext('webgl2', {
        antialias: true, alpha: false, depth: true, preserveDrawingBuffer: true,
      });
      if (!this.gl) throw new Error('WebGL2 is not available in this browser');
      /* What the last upload cost and whether it worked. A scene of several
       * million triangles is hundreds of megabytes of vertex buffers, and a
       * card that cannot find the room says so once, quietly, in a return
       * value nobody reads — leaving a viewport that draws nothing over a
       * status line that says how many triangles are in it. */
      this.uploadError = null;
      this.uploadBytes = 0;
      // Losing the context happens a frame or more after the upload that
      // caused it, so there is nobody left to return a failure to: whoever
      // wants to say so is told when it happens.
      this.canvas.addEventListener('webglcontextlost', (event) => {
        event.preventDefault();
        this.uploadError = 'the graphics context was lost';
        if (this.onDrawFailure) this.onDrawFailure(this.uploadError, this.uploadBytes);
      });

      this.mode = 0;
      this.upAxis = 'y';
      /** Which environment is showing, and the sun direction it implies. */
      this.env = ENVIRONMENTS.studio;
      this.sun = [0.42, 0.74, 0.50];
      /** Which of the mesh's own axes are mirrored, as ±1 per axis. */
      this.flips = [1, 1, 1];
      this.hasUv = false;
      this.showTextures = true;
      this.triangleCount = 0;
      this.yaw = 0.7;
      this.pitch = 0.35;
      this.distance = 4;
      this.target = [0, 0, 0];
      this.radius = 1;
      /** Quarter turns added to the heading the model opens on. */
      this.heading = 0;
      this.autoRotate = false;
      this.dirty = true;
      this._frame = 0;

      this._initProgram();
      this._initBuffers();
      this._initGround();
      this._bindInput();

      const gl = this.gl;
      gl.enable(gl.DEPTH_TEST);
      gl.enable(gl.CULL_FACE);
      gl.cullFace(gl.BACK);
      this.setEnvironment('studio');

      this._loop = this._loop.bind(this);
      requestAnimationFrame(this._loop);
    }

    _compile(type, source) {
      const gl = this.gl;
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        throw new Error(`shader failed to compile: ${gl.getShaderInfoLog(shader)}`);
      }
      return shader;
    }

    _initProgram() {
      const gl = this.gl;
      const program = gl.createProgram();
      gl.attachShader(program, this._compile(gl.VERTEX_SHADER, VERTEX_SHADER));
      gl.attachShader(program, this._compile(gl.FRAGMENT_SHADER, FRAGMENT_SHADER));
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        throw new Error(`program failed to link: ${gl.getProgramInfoLog(program)}`);
      }
      this.program = program;
      this.uniforms = {
        modelView: gl.getUniformLocation(program, 'uModelView'),
        projection: gl.getUniformLocation(program, 'uProjection'),
        normalMatrix: gl.getUniformLocation(program, 'uNormalMatrix'),
        mode: gl.getUniformLocation(program, 'uMode'),
        clayColour: gl.getUniformLocation(program, 'uClayColour'),
        palette: gl.getUniformLocation(program, 'uPalette'),
        paletteSize: gl.getUniformLocation(program, 'uPaletteSize'),
        textures: gl.getUniformLocation(program, 'uTextures'),
        finish: gl.getUniformLocation(program, 'uFinish'),
        bump: gl.getUniformLocation(program, 'uBump'),
        detail: gl.getUniformLocation(program, 'uDetail'),
        glow: gl.getUniformLocation(program, 'uGlow'),
        normalDetail: gl.getUniformLocation(program, 'uNormalDetail'),
        acMaps: gl.getUniformLocation(program, 'uAcMaps'),
        lights: gl.getUniformLocation(program, 'uLights'),
        lightCount: gl.getUniformLocation(program, 'uLightCount'),
        lightsOn: gl.getUniformLocation(program, 'uLightsOn'),
        useTextures: gl.getUniformLocation(program, 'uUseTextures'),
        shaders: gl.getUniformLocation(program, 'uShaders'),
        viewToWorld: gl.getUniformLocation(program, 'uViewToWorld'),
        pass: gl.getUniformLocation(program, 'uPass'),
        behind: gl.getUniformLocation(program, 'uBehind'),
        bend: gl.getUniformLocation(program, 'uBend'),
        opaqueLimit: gl.getUniformLocation(program, 'uOpaqueLimit'),
        highlight: gl.getUniformLocation(program, 'uHighlight'),
        selected: gl.getUniformLocation(program, 'uSelected'),
        parts: gl.getUniformLocation(program, 'uParts'),
        partCount: gl.getUniformLocation(program, 'uPartCount'),
        explode: gl.getUniformLocation(program, 'uExplode'),
        anim: gl.getUniformLocation(program, 'uAnim'),
        animated: gl.getUniformLocation(program, 'uAnimated'),
        centre: gl.getUniformLocation(program, 'uCentre'),
        envZenith: gl.getUniformLocation(program, 'ENV_ZENITH'),
        envHorizon: gl.getUniformLocation(program, 'ENV_HORIZON'),
        envGround: gl.getUniformLocation(program, 'ENV_GROUND'),
        envSoftbox: gl.getUniformLocation(program, 'ENV_SOFTBOX'),
        sunColour: gl.getUniformLocation(program, 'SUN_COLOUR'),
        sunDir: gl.getUniformLocation(program, 'SUN_DIR'),
        envBounce: gl.getUniformLocation(program, 'ENV_BOUNCE'),
        backdropTop: gl.getUniformLocation(program, 'BACKDROP_TOP'),
        backdropBase: gl.getUniformLocation(program, 'BACKDROP_BASE'),
      };

      this.pickProgram = this._link(PICK_VERTEX, PICK_FRAGMENT, 'pick');
      this.outlineProgram = this._link(OUTLINE_VERTEX, OUTLINE_FRAGMENT, 'outline');
      this.outlineUniforms = {
        ids: gl.getUniformLocation(this.outlineProgram, 'uIds'),
        picked: gl.getUniformLocation(this.outlineProgram, 'uPicked'),
        texel: gl.getUniformLocation(this.outlineProgram, 'uTexel'),
        partCount: gl.getUniformLocation(this.outlineProgram, 'uPartCount'),
        width: gl.getUniformLocation(this.outlineProgram, 'uWidth'),
        colour: gl.getUniformLocation(this.outlineProgram, 'uColour'),
      };
      this.pickUniforms = {
        modelView: gl.getUniformLocation(this.pickProgram, 'uModelView'),
        projection: gl.getUniformLocation(this.pickProgram, 'uProjection'),
        parts: gl.getUniformLocation(this.pickProgram, 'uParts'),
        partCount: gl.getUniformLocation(this.pickProgram, 'uPartCount'),
        explode: gl.getUniformLocation(this.pickProgram, 'uExplode'),
        anim: gl.getUniformLocation(this.pickProgram, 'uAnim'),
        animated: gl.getUniformLocation(this.pickProgram, 'uAnimated'),
        centre: gl.getUniformLocation(this.pickProgram, 'uCentre'),
      };

      const background = gl.createProgram();
      gl.attachShader(background, this._compile(gl.VERTEX_SHADER, BACKGROUND_VERTEX));
      gl.attachShader(background, this._compile(gl.FRAGMENT_SHADER, BACKGROUND_FRAGMENT));
      gl.linkProgram(background);
      if (!gl.getProgramParameter(background, gl.LINK_STATUS)) {
        throw new Error(`background program failed to link: ${gl.getProgramInfoLog(background)}`);
      }
      this.backgroundProgram = background;
      this.backgroundUniforms = {
        invProjection: gl.getUniformLocation(background, 'uInvProjection'),
        viewToWorld: gl.getUniformLocation(background, 'uViewToWorld'),
        envZenith: gl.getUniformLocation(background, 'ENV_ZENITH'),
        envHorizon: gl.getUniformLocation(background, 'ENV_HORIZON'),
        envGround: gl.getUniformLocation(background, 'ENV_GROUND'),
        envSoftbox: gl.getUniformLocation(background, 'ENV_SOFTBOX'),
        sunColour: gl.getUniformLocation(background, 'SUN_COLOUR'),
        sunDir: gl.getUniformLocation(background, 'SUN_DIR'),
        envBounce: gl.getUniformLocation(background, 'ENV_BOUNCE'),
        backdropTop: gl.getUniformLocation(background, 'BACKDROP_TOP'),
        backdropBase: gl.getUniformLocation(background, 'BACKDROP_BASE'),
      };
      // A vertex array is still required to draw, even with no attributes.
      this.backgroundVao = gl.createVertexArray();

      this.shadowProgram = this._link(SHADOW_VERTEX, SHADOW_FRAGMENT, 'shadow');
      this.shadowUniforms = {
        parts: gl.getUniformLocation(this.shadowProgram, 'uParts'),
        partCount: gl.getUniformLocation(this.shadowProgram, 'uPartCount'),
        explode: gl.getUniformLocation(this.shadowProgram, 'uExplode'),
        anim: gl.getUniformLocation(this.shadowProgram, 'uAnim'),
        animated: gl.getUniformLocation(this.shadowProgram, 'uAnimated'),
        centre: gl.getUniformLocation(this.shadowProgram, 'uCentre'),
        shadowMatrix: gl.getUniformLocation(this.shadowProgram, 'uShadowMatrix'),
        model: gl.getUniformLocation(this.shadowProgram, 'uModel'),
      };

      this.groundProgram = this._link(GROUND_VERTEX, GROUND_FRAGMENT, 'ground');
      this.groundUniforms = {
        modelView: gl.getUniformLocation(this.groundProgram, 'uModelView'),
        projection: gl.getUniformLocation(this.groundProgram, 'uProjection'),
        radius: gl.getUniformLocation(this.groundProgram, 'uRadius'),
        height: gl.getUniformLocation(this.groundProgram, 'uHeight'),
        envZenith: gl.getUniformLocation(this.groundProgram, 'ENV_ZENITH'),
        envHorizon: gl.getUniformLocation(this.groundProgram, 'ENV_HORIZON'),
        envGround: gl.getUniformLocation(this.groundProgram, 'ENV_GROUND'),
        envSoftbox: gl.getUniformLocation(this.groundProgram, 'ENV_SOFTBOX'),
        sunColour: gl.getUniformLocation(this.groundProgram, 'SUN_COLOUR'),
        sunDir: gl.getUniformLocation(this.groundProgram, 'SUN_DIR'),
        envBounce: gl.getUniformLocation(this.groundProgram, 'ENV_BOUNCE'),
        backdropTop: gl.getUniformLocation(this.groundProgram, 'BACKDROP_TOP'),
        backdropBase: gl.getUniformLocation(this.groundProgram, 'BACKDROP_BASE'),
      };
      this.uniforms.model = gl.getUniformLocation(program, 'uModel');
      for (const [name, uniforms] of [[this.groundProgram, this.groundUniforms],
        [program, this.uniforms]]) {
        Object.assign(uniforms, {
          shadowMap: gl.getUniformLocation(name, 'uShadowMap'),
          shadowMatrix: gl.getUniformLocation(name, 'uShadowMatrix'),
          shadowTexel: gl.getUniformLocation(name, 'uShadowTexel'),
          shadowReady: gl.getUniformLocation(name, 'uShadowReady'),
        });
      }
    }

    _link(vertexSource, fragmentSource, label) {
      const gl = this.gl;
      const program = gl.createProgram();
      gl.attachShader(program, this._compile(gl.VERTEX_SHADER, vertexSource));
      gl.attachShader(program, this._compile(gl.FRAGMENT_SHADER, fragmentSource));
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        throw new Error(`${label} program failed to link: ${gl.getProgramInfoLog(program)}`);
      }
      return program;
    }

    /** A depth buffer rendered from the sun, and a quad for the floor. */
    _initGround() {
      const gl = this.gl;
      this.shadowSize = 2048;
      this.shadowTexture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.shadowTexture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, this.shadowSize,
        this.shadowSize, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
      // Comparison sampling: the hardware filters the depth test itself.
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.bindTexture(gl.TEXTURE_2D, null);

      this.shadowBuffer = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowBuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D,
        this.shadowTexture, 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      this.shadowReady = false;
      this.shadowStale = true;
      this.showGround = true;
      this.shadowRenders = 0;

      this.groundVao = gl.createVertexArray();
      gl.bindVertexArray(this.groundVao);
      this.groundBuffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, this.groundBuffer);
      gl.bufferData(gl.ARRAY_BUFFER,
        new Float32Array([-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.bindVertexArray(null);
    }

    /**
     * The sun's view of the scene: an orthographic box just large enough to
     * hold the model, so the depth map spends its resolution on the model.
     */
    _shadowMatrix() {
      const radius = Math.max(this.radius, 1e-4) * 1.15;
      const distance = radius * 3;
      const eye = this.sun.map((v) => v * distance);
      const view = lookAt(eye, [0, 0, 0], [0, 1, 0]);
      const projection = orthographic(radius, radius * 4);
      return multiply(projection, view);
    }

    _initBuffers() {
      const gl = this.gl;
      this.vao = gl.createVertexArray();
      gl.bindVertexArray(this.vao);
      this.positionBuffer = gl.createBuffer();
      this.normalBuffer = gl.createBuffer();
      this.materialBuffer = gl.createBuffer();
      this.uvBuffer = gl.createBuffer();
      this.partBuffer = gl.createBuffer();

      const attach = (buffer, location, size) => {
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.enableVertexAttribArray(location);
        gl.vertexAttribPointer(location, size, gl.FLOAT, false, 0, 0);
      };
      attach(this.positionBuffer, 0, 3);
      attach(this.normalBuffer, 1, 3);
      attach(this.materialBuffer, 2, 1);
      attach(this.uvBuffer, 3, 2);
      attach(this.partBuffer, 4, 1);
      /* The triangles sorted into the two halves of the scene, solid first.
       * An element buffer is no concern of `drawArrays`, so the passes that
       * want the whole mesh go on reading it exactly as they did. */
      this.orderBuffer = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.orderBuffer);
      gl.bindVertexArray(null);

      this.paletteTexture = gl.createTexture();
      this.paletteSize = 0;
      gl.bindTexture(gl.TEXTURE_2D, this.paletteTexture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.bindTexture(gl.TEXTURE_2D, null);

      // And one texel per light, three rows of them: see setLightSources.
      this.lightTexture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.lightTexture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.bindTexture(gl.TEXTURE_2D, null);

      this.textureArray = gl.createTexture();
      this.textureLayers = 0;
      this.finishArray = gl.createTexture();
      this.finishLayers = 0;
      this.bumpArray = gl.createTexture();
      this.bumpLayers = 0;
      this.detailArray = gl.createTexture();
      this.detailLayers = 0;
      this.glowArray = gl.createTexture();
      this.glowLayers = 0;
      this.normalDetailArray = gl.createTexture();
      this.acMapsArray = gl.createTexture();
      this.normalDetailLayers = 0;
      this.acMapsLayers = 0;
      this.lightSources = [];
      this.lightCount = 0;
      this.lightsOn = false;
      /* Whether a game's own material model is used where a file states one.
       * Off until something says otherwise, so a viewer nobody has told
       * anything draws exactly what it drew before this existed. */
      this.acShaders = false;
      this.hasTransparency = false;
      this.transparentMaterials = 0;
      this.highlight = -1;

      // One texel per part, holding where its middle is: the explode reads it
      // per vertex, so pulling the scene apart costs nothing to rebuild.
      this.partTexture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.partTexture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.bindTexture(gl.TEXTURE_2D, null);
      /* And one texel per part again, holding where the animation beside the
       * car has moved it to. Kept apart from the parts texture rather than
       * added to it as three more rows: the parts are settled once a car is
       * open and this changes every time the slider moves, and re-uploading a
       * car's lens colours sixty times a second to say a door is ajar is the
       * one thing worth avoiding here. */
      this.animTexture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.animTexture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.bindTexture(gl.TEXTURE_2D, null);
      this.animated = false;
      /* And one texel per part once more, saying whether it is picked out.
       * A byte a part rather than a number in a uniform: the outline goes
       * round a set of parts now, since a merge is asked for over several at
       * once, and a set is not something a uniform can be handed. */
      this.pickedTexture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.pickedTexture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.bindTexture(gl.TEXTURE_2D, null);
      this.parts = [];
      this.partCount = 0;
      this.explode = 0;
      this.selectedPart = -1;
      this.selectedParts = [];
      this.pickBuffer = null;
      this.pickTexture = null;
      this.pickDepth = null;
      this.pickSize = [0, 0];
    }

    /**
     * The scene's parts: what each is called, where its middle is, and how big
     * it is. The centres drive the explode; the rest is what a click reports.
     */
    /**
     * The lamps a car carries as lights rather than as surfaces.
     *
     * Each is where it is, which way it points, how far it reaches and how
     * tight its cone — three texels a light, the same way the parts are held.
     * The positions are in the model's own space and are put through uModel
     * in the shader, so flipping an axis or standing a Z-up car up takes the
     * lights with it.
     */
    setLightSources(lights) {
      const gl = this.gl;
      this.lightSources = Array.isArray(lights) ? lights.slice(0, MAX_LIGHTS) : [];
      this.lightCount = this.lightSources.length;
      this.dirty = true;
      if (!this.lightCount) return;
      const data = new Float32Array(this.lightCount * 12);
      this.lightSources.forEach((light, i) => {
        const at = i * 4;
        const position = light.position || [0, 0, 0];
        data[at] = position[0];
        data[at + 1] = position[1];
        data[at + 2] = position[2];
        data[at + 3] = Math.max(light.range || 1, 1e-3);
        const colour = light.colour || [1, 1, 1];
        const to = (this.lightCount + i) * 4;
        data[to] = Math.max(0, colour[0]);
        data[to + 1] = Math.max(0, colour[1]);
        data[to + 2] = Math.max(0, colour[2]);
        /* A cone as the cosine of its half-angle, which is what the shader
         * compares against. A spot of 180 or none at all is a lamp that
         * shines every way, and -1 is every direction at once. */
        const spot = light.spot > 0 && light.spot < 180
          ? Math.cos((light.spot / 2) * Math.PI / 180) : -1;
        data[to + 3] = spot;
        const way = light.direction || [0, -1, 0];
        const length = Math.hypot(way[0], way[1], way[2]) || 1;
        const on = (this.lightCount * 2 + i) * 4;
        data[on] = way[0] / length;
        data[on + 1] = way[1] / length;
        data[on + 2] = way[2] / length;
        data[on + 3] = Math.min(Math.max(light.sharpness, 0), 1) || 0.5;
      });
      gl.bindTexture(gl.TEXTURE_2D, this.lightTexture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, this.lightCount, 3, 0,
        gl.RGBA, gl.FLOAT, data);
      gl.bindTexture(gl.TEXTURE_2D, null);
    }

    /** Whether the car's lights are on. */
    setLightsOn(on) {
      this.lightsOn = on !== false;
      this.dirty = true;
    }

    /**
     * Whether a game's own material model is used, where a file states one.
     *
     * Costs a uniform and a redraw. The palette already carries both answers,
     * so nothing here is re-derived, regrouped, re-sorted or re-uploaded — and
     * no material crosses between the opaque and the blended halves, which is
     * the one change that would cost a walk over every triangle.
     */
    setAcShaders(on) {
      this.acShaders = on === true;
      this.dirty = true;
    }
    setParts(parts) {
      const gl = this.gl;
      this.parts = Array.isArray(parts) ? parts : [];
      this.partCount = this.parts.length;
      this.selectedPart = -1;
      this.selectedParts = [];
      this._uploadPicked();
      /* A different set of parts is a different car, or the same one settled
       * again. Either way what was uploaded is one part per texel of a list
       * that no longer exists, so the animation comes off and is put back by
       * whoever still has a clip on. */
      this.animated = false;
      if (!this.partCount) { this.dirty = true; return; }
      /* Four rows: where each part's middle is, what colour of lens it is, and
       * the two colours it gives off as a lamp — lit and unlit.
       *
       * The second is a part's own and not its material's — a car's glass is
       * one grey picture however many lamps wear it, and what makes a Renault
       * 5's fog lamps yellow and its indicators amber is stated per mesh in
       * the car's lighting config. Its `glass_fog` mesh wears the material its
       * `glass_platelight` mesh wears, and the two are given different
       * colours, so there is nowhere else for it to go. */
      const data = new Float32Array(this.partCount * 16);
      this.parts.forEach((part, i) => {
        const centre = part.centre || [0, 0, 0];
        data[i * 4] = centre[0];
        data[i * 4 + 1] = centre[1];
        data[i * 4 + 2] = centre[2];
        data[i * 4 + 3] = 1;
        const lens = Array.isArray(part.lens) ? part.lens : null;
        const at = (this.partCount + i) * 4;
        data[at] = lens ? lens[0] : 1;
        data[at + 1] = lens ? lens[1] : 1;
        data[at + 2] = lens ? lens[2] : 1;
        data[at + 3] = lens ? 1 : 0;
        /* And what this part gives off as a lamp, lit and unlit. A car's
         * lighting config names meshes rather than materials — one lamp
         * housing wears the same red plastic as the next and they are told to
         * light up differently — so this belongs beside the lens and not in
         * the palette. */
        const lamp = part.lamp || null;
        const litAt = (this.partCount * 2 + i) * 4;
        const darkAt = (this.partCount * 3 + i) * 4;
        for (let k = 0; k < 3; k++) {
          data[litAt + k] = lamp && lamp.on ? Math.max(0, lamp.on[k] || 0) : 0;
          data[darkAt + k] = lamp && lamp.off ? Math.max(0, lamp.off[k] || 0) : 0;
        }
        data[litAt + 3] = lamp ? 1 : 0;
        /* And whether the car's config takes this part away. A number plate a
         * livery does not want is the commonest thing a model replacement
         * says, and it is said per skin — so it is held here, where changing
         * the skin can change it without the scene being built again. */
        data[darkAt + 3] = part.hidden ? 1 : 0;
      });
      gl.bindTexture(gl.TEXTURE_2D, this.partTexture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, this.partCount, 4, 0,
        gl.RGBA, gl.FLOAT, data);
      gl.bindTexture(gl.TEXTURE_2D, null);
      this._updateRadius();
      this.dirty = true;
    }

    /** Hand a program everything the explode and the animation need. */
    _bindParts(uniforms) {
      const gl = this.gl;
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, this.partTexture);
      gl.uniform1i(uniforms.parts, 3);
      gl.uniform1i(uniforms.partCount, this.partCount);
      gl.uniform1f(uniforms.explode, this.explode || 0);
      gl.activeTexture(gl.TEXTURE11);
      gl.bindTexture(gl.TEXTURE_2D, this.animTexture);
      gl.uniform1i(uniforms.anim, 11);
      gl.uniform1i(uniforms.animated, this.animated ? 1 : 0);
      const centre = this.modelCentre || [0, 0, 0];
      gl.uniform3f(uniforms.centre, centre[0], centre[1], centre[2]);
      gl.activeTexture(gl.TEXTURE0);
    }

    /**
     * Upload the scene's real materials, one column per material in the order
     * they connect to the model, which is what the per-polygon material index
     * refers to.
     *
     * Seven rows: the diffuse colour with the texture layer in alpha, the
     * specular colour with roughness in alpha, then opacity, the material
     * group, the metallic-roughness map's layer and the metalness that map
     * scales, then the relief — which map shapes the surface, how strongly and
     * which kind it is — then the clear coat, which is how much a mirror
     * laid over the whole reflects and how polished that mirror is, beside how
     * the file asked to be blended and the threshold it asked to be cut at,
     * then the grain, and last the shape of the Fresnel: how fast what the
     * surface returns of the world rises as it turns away, and how far it is
     * let get.
     *
     * Floats, because the values are linear and eight bits of a linear ramp
     * bands badly in the darks — the Mercedes' interior sits at 0.05.
     */
    setPalette(materials) {
      const gl = this.gl;
      this.paletteSize = materials.length;
      this.hasTransparency = false;
      this.hasLens = false;
      this.transparentMaterials = 0;
      if (!materials.length) {
        this.blendedSlots = null;
        this.orderStale = true;
        this.dirty = true;
        return;
      }
      const width = materials.length;
      const data = new Float32Array(width * PALETTE_ROWS * 4);
      //: Which slots are see-through, which is the same question the shader
      //: asks of the same two numbers a few lines from the bottom.
      const blendedSlots = new Uint8Array(width);
      materials.forEach((material, i) => {
        const rgb = material.colour || [0.72, 0.73, 0.76];
        const specular = material.specular || [0.04, 0.04, 0.04];
        for (let k = 0; k < 3; k++) {
          data[i * 4 + k] = Math.max(0, rgb[k] || 0);
          data[(width + i) * 4 + k] = Math.max(0, specular[k] || 0);
        }
        // Layer index + 1, so 0 reads as "this material has no texture".
        const layer = Number.isInteger(material.layer) ? material.layer : -1;
        data[i * 4 + 3] = Math.max(0, layer + 1);
        data[(width + i) * 4 + 3] = Math.min(1, Math.max(0.05,
          typeof material.roughness === 'number' ? material.roughness : 0.5));
        /* How much of what stands behind it this surface hides: how much of
         * the surface is there at all, times how much of the light it stops.
         * The two are stated apart because they answer different questions —
         * a windscreen at a quarter alpha and full transmission is a sheet you
         * see through, not a sheet that is a quarter there — and they only
         * have to be one number here, where something is drawn. What it
         * reflects is added back at the bottom of the shader, so a sheet that
         * hides nothing is still a sheet.
         *
         * And what it lets through goes up whole beside the two folded
         * together, because how much of the light a surface passes is also
         * what says a colour of its own is a filter rather than a film — a
         * tail lamp's lens states both, and folded alone it comes to nought
         * and is drawn as nothing. */
        const through = typeof material.transmission === 'number'
          ? Math.min(1, Math.max(0, material.transmission)) : 0;
        const opacity = (typeof material.opacity === 'number'
          ? Math.min(1, Math.max(0, material.opacity)) : 1) * (1 - through);
        data[(width * 2 + i) * 4] = opacity;
        data[(width * 12 + i) * 4] = through;
        // Which material this slot belongs to, for the highlight.
        data[(width * 2 + i) * 4 + 1] = Number.isInteger(material.group) ? material.group : -1;
        // The metallic-roughness map, the same way round as the diffuse one,
        // and the metalness it multiplies.
        const finishLayer = Number.isInteger(material.finishLayer) ? material.finishLayer : -1;
        data[(width * 2 + i) * 4 + 2] = Math.max(0, finishLayer + 1);
        data[(width * 2 + i) * 4 + 3] = typeof material.metallic === 'number'
          ? Math.min(1, Math.max(0, material.metallic)) : 0;
        // The map that shapes the surface: which layer, how strongly it is
        // taken, and whether it states a direction or a height.
        const bumpLayer = Number.isInteger(material.bumpLayer) ? material.bumpLayer : -1;
        data[(width * 3 + i) * 4] = Math.max(0, bumpLayer + 1);
        data[(width * 3 + i) * 4 + 1] = typeof material.bumpStrength === 'number'
          ? Math.max(0, material.bumpStrength) : 1;
        data[(width * 3 + i) * 4 + 2] = material.bumpIsNormalMap ? 1 : 0;
        /* Whether this material's colour tints its texture or is replaced by
         * it. Replaced, ordinarily — that is what most tools and viewers do
         * with a bound diffuse map, and a file's flat colour is a stand-in for
         * the picture rather than a thing to multiply through it. But the map
         * under a car's paint is the panels in white on black, and the colour
         * is what the game multiplies through it: replaced by the colour the
         * shut lines and the badge go with it, replaced by the map the car is
         * white whichever skin is on. */
        data[(width * 3 + i) * 4 + 3] = material.tintTexture ? 1 : 0;
        // The clear coat: how much of it comes back facing you, and how
        // polished it is. Nothing at zero, which is every surface without one.
        data[(width * 4 + i) * 4] = typeof material.coat === 'number'
          ? Math.min(1, Math.max(0, material.coat)) : 0;
        data[(width * 4 + i) * 4 + 1] = typeof material.coatRoughness === 'number'
          ? Math.min(1, Math.max(0.05, material.coatRoughness)) : 0.05;
        /* How the file asked to be blended, and against what.
         *
         * Only meaningful with a colour texture to read the alpha out of, so a
         * material that names none is left opaque rather than sent to a pass
         * that would draw it exactly as the solid one already had.
         */
        const painted = Number.isInteger(material.layer) && material.layer >= 0;
        const mode = painted ? ALPHA_MODES[material.alphaMode] || 0 : 0;
        data[(width * 4 + i) * 4 + 2] = mode;
        data[(width * 4 + i) * 4 + 3] = typeof material.alphaCutoff === 'number'
          ? Math.min(1, Math.max(0, material.alphaCutoff)) : 0.5;
        /* The grain tiled over the surface, and how many times across it.
         *
         * A game's interior is one atlas of flat panels with the leather, the
         * carpet and the carbon laid over them a hundred times across — an
         * Audi S8 has thirty-eight materials wearing one, and it is where nine
         * of the fifteen files in each of its skins go. Without it the cabin
         * is the atlas: flat grey shapes, and a skin that changes nothing. */
        const detailLayer = Number.isInteger(material.detailLayer)
          ? material.detailLayer : -1;
        data[(width * 5 + i) * 4] = Math.max(0, detailLayer + 1);
        data[(width * 5 + i) * 4 + 1] = typeof material.detailTiling === 'number'
          ? Math.max(0, material.detailTiling) : 1;
        // Taken as neutral at its own average, so a grain changes the surface
        // and not how bright the car is.
        data[(width * 5 + i) * 4 + 2] = typeof material.detailScale === 'number'
          ? Math.min(GRAIN_CEILING, Math.max(GRAIN_FLOOR, material.detailScale)) : 1;
        /* How much of the sun's highlight the surface takes, where the file
         * says. Nothing states it but a game's material, and one that says
         * nothing takes all of it. */
        data[(width * 5 + i) * 4 + 3] = typeof material.specularWeight === 'number'
          ? Math.min(1, Math.max(0, material.specularWeight)) : 1;
        /* The shape that goes with that grain: which layer, and how much of
         * its slope is taken. Held inside the unit range — the files write
         * -4 and 1000 among the 575 that state one, and neither is a share of
         * anything — with a median of 1, which is the whole of it. */
        const fineLayer = Number.isInteger(material.detailNormalLayer)
          ? material.detailNormalLayer : -1;
        data[(width * 8 + i) * 4] = Math.max(0, fineLayer + 1);
        data[(width * 8 + i) * 4 + 1] = typeof material.detailNormalBlend === 'number'
          ? Math.min(1, Math.max(0, material.detailNormalBlend)) : 1;
        /* And the shape of the Fresnel this surface returns the world with.
         *
         * A file that says nothing gets the plain Schlick — a fifth power,
         * with nothing over it — which is what every reader but a game's own
         * means by a reflection. A `.kn5` says both, and both matter: the
         * exponent is what makes a windscreen a sheet of glass across the
         * whole of itself rather than a rim of light at its edge, and the
         * ceiling is what keeps a rubber seal from turning to chrome there. */
        data[(width * 6 + i) * 4] = typeof material.fresnelExp === 'number'
          ? Math.min(SCHLICK_POWER, Math.max(0, material.fresnelExp)) : SCHLICK_POWER;
        data[(width * 6 + i) * 4 + 1] = typeof material.fresnelCeiling === 'number'
          ? Math.min(1, Math.max(0, material.fresnelCeiling)) : 1;
        /* How tight this surface answers a light with, where it says so apart
         * from how rough it is. Nought is a material that says nothing, and
         * then its own roughness stands. */
        data[(width * 6 + i) * 4 + 2] = typeof material.sunRoughness === 'number'
          ? Math.min(1, Math.max(0.05, material.sunRoughness)) : 0;
        // And whether what it returns is added on top of what is behind it.
        data[(width * 6 + i) * 4 + 3] = material.additive ? 1 : 0;
        /* And what it gives off on its own, with the picture of that where it
         * has one.
         *
         * Not held under white: a game states 15 for a dash LED, which is how
         * much brighter than the room the thing reads rather than a shade it
         * is painted. The tone map at the end is what brings it back down, and
         * what it leaves is a blown white core with the colour around it,
         * which is what a small bright light looks like. */
        const glow = material.emissive || [0, 0, 0];
        for (let k = 0; k < 3; k++) {
          data[(width * 7 + i) * 4 + k] = Math.max(0, glow[k] || 0);
        }
        const glowLayer = Number.isInteger(material.emissiveLayer)
          ? material.emissiveLayer : -1;
        data[(width * 7 + i) * 4 + 3] = Math.max(0, glowLayer + 1);
        /* And the same surface as the game states it, beside the reading
         * derived from it in rows 0 and 1.
         *
         * Both are carried so the switch between them is a uniform: a palette
         * re-derived per click would be regrouped, re-sorted and re-uploaded,
         * and a material crossing between the opaque and the blended halves
         * would take half a million triangles and the sun's view with it.
         *
         * The fourth channel is whether there is a game's material here at
         * all. A `.blend`, an `.obj` and an `.fbx` state none of this, and a
         * switch thrown over one of those has nothing to switch to — so it
         * reads nought and the derived surface stands whichever way it is
         * set. */
        const ac = material.ac;
        data[(width * 9 + i) * 4] = ac && typeof ac.weight === 'number'
          ? Math.min(1, Math.max(0, ac.weight)) : 0;
        data[(width * 9 + i) * 4 + 1] = ac && typeof ac.facing === 'number'
          ? Math.min(1, Math.max(0, ac.facing)) : 0;
        // And the game's own per-texel finish, offset by one so nought reads
        // as "this material has none".
        const acMapsLayer = Number.isInteger(material.acMapsLayer)
          ? material.acMapsLayer : -1;
        data[(width * 9 + i) * 4 + 2] = Math.max(0, acMapsLayer + 1);
        data[(width * 9 + i) * 4 + 3] = ac ? 1 : 0;
        /* How many times each of its two pictures is tiled across it, where
         * the shader states them apart. One is every surface that does not,
         * which is all but the 32 materials to hand wearing `ksPerPixelNM_UVMult`
         * — a tyre sidewall carrying lettering at one scale and a grain at
         * another off two pictures otherwise the same size. */
        data[(width * 10 + i) * 4] = ac && typeof ac.diffuseTiling === 'number'
          ? Math.max(1e-4, ac.diffuseTiling) : 1;
        data[(width * 10 + i) * 4 + 1] = ac && typeof ac.normalTiling === 'number'
          ? Math.max(1e-4, ac.normalTiling) : 1;
        /* And where on its pictures the surface is read at all, for a file
         * that addresses a map through coordinates that are not the map's own.
         *
         * A scale and an offset, the identity for everything that states
         * neither — which is every FBX and every glTF but the ones written by
         * a tool that packs several maps into one picture. A Sketchfab car
         * states a twentieth on its body: its UVs run across an atlas twenty
         * times over, and the scale is what brings them back onto the panel. */
        const uvScale = Array.isArray(material.uvScale) ? material.uvScale : null;
        const uvOffset = Array.isArray(material.uvOffset) ? material.uvOffset : null;
        data[(width * 11 + i) * 4] = uvScale && typeof uvScale[0] === 'number' ? uvScale[0] : 1;
        data[(width * 11 + i) * 4 + 1] = uvScale && typeof uvScale[1] === 'number' ? uvScale[1] : 1;
        data[(width * 11 + i) * 4 + 2] = uvOffset && typeof uvOffset[0] === 'number' ? uvOffset[0] : 0;
        data[(width * 11 + i) * 4 + 3] = uvOffset && typeof uvOffset[1] === 'number' ? uvOffset[1] : 0;
        /* And whether the picture repeats past its own edges on each axis, or
         * is held to them. 33071 is glTF's CLAMP_TO_EDGE, which is also what
         * an FBX means by a wrap mode of 1; anything else repeats.
         *
         * On row 12 beside how much light the surface passes because row 11 is
         * full, and because the array these coordinates read from repeats
         * whatever a material says — every layer of it shares one sampler, and
         * a grain tiled sixty times across a seat is most of what it carries.
         * So the mode is answered on the coordinate in the shader instead. */
        data[(width * 12 + i) * 4 + 1] = material.wrapS === 33071 ? 1 : 0;
        data[(width * 12 + i) * 4 + 2] = material.wrapT === 33071 ? 1 : 0;
        if (opacity < OPAQUE || mode === 1) {
          this.hasTransparency = true;
          // Glass with a shape to it, which is drawn by what it bends.
          if (through > 0 && bumpLayer >= 0) this.hasLens = true;
          this.transparentMaterials++;
          blendedSlots[i] = 1;
        }
      });
      /* And whether that answer moved. Most of what this is called for — a
       * colour, a roughness, a name — leaves it where it was, and only a
       * material crossing between the two halves is worth walking half a
       * million triangles for. The sun's view changes with it. */
      const was = this.blendedSlots;
      let moved = !was || was.length !== width;
      if (!moved) {
        for (let i = 0; i < width; i++) {
          if (was[i] !== blendedSlots[i]) { moved = true; break; }
        }
      }
      if (moved) {
        this.orderStale = true;
        this.shadowStale = true;
      }
      this.blendedSlots = blendedSlots;
      gl.bindTexture(gl.TEXTURE_2D, this.paletteTexture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, width, PALETTE_ROWS, 0,
        gl.RGBA, gl.FLOAT, data);
      gl.bindTexture(gl.TEXTURE_2D, null);
      this.dirty = true;
    }

    /**
     * Upload decoded images as a 2D array texture, one layer each.
     *
     * Array layers must share dimensions, so every image is resampled into one
     * shape first — the widest and the tallest in the set, within a budget.
     * See `_layerSize`. That costs some fidelity on a picture unlike the rest
     * of them but keeps the whole mesh to a single draw call.
     */
    async setTextures(images, edge = null) {
      this.textureLayers = images.length;
      // sRGB storage: image files hold display-encoded colour, and shading has
      // to happen in linear light. The sampler undoes the encoding for free.
      return this._uploadArray(this.textureArray, images, this.gl.SRGB8_ALPHA8, edge);
    }

    /**
     * The same, for the maps that are numbers rather than pictures.
     *
     * A metallic-roughness map is measured, not seen: its green is a roughness
     * and its blue a metalness, both already linear. Decoding it as sRGB would
     * bend both curves, so it is stored as it was written.
     */
    async setFinishTextures(images, edge = null) {
      this.finishLayers = images.length;
      return this._uploadArray(this.finishArray, images, this.gl.RGBA8, edge);
    }

    /**
     * The same again, for the maps that say what shape the surface is.
     *
     * A normal map holds a direction and a bump map a height; neither is a
     * picture, and decoding either as sRGB would bend what it says. Stored as
     * written, like the metallic-roughness maps beside them.
     */
    async setBumpTextures(images, edge = null) {
      this.bumpLayers = images.length;
      return this._uploadArray(this.bumpArray, images, this.gl.RGBA8, edge);
    }

    /**
     * The grain a surface is tiled over with, which is a picture and not a
     * measurement — so sRGB, as the base colour is.
     */
    async setDetailTextures(images, edge = null) {
      this.detailLayers = images.length;
      return this._uploadArray(this.detailArray, images, this.gl.SRGB8_ALPHA8, edge);
    }

    /**
     * The pictures of what a surface gives off, where it gives off a shape
     * rather than a flat colour.
     *
     * sRGB, like the base colour and unlike the maps that carry numbers: a
     * glow map is a picture of a lit dial or a lit badge, drawn the way a
     * picture is drawn.
     */
    async setGlowTextures(images, edge = null) {
      this.glowLayers = images.length;
      return this._uploadArray(this.glowArray, images, this.gl.SRGB8_ALPHA8, edge);
    }

    /**
     * The shape that goes with a grain, tiled the same number of times.
     *
     * Not sRGB: a normal map is three numbers about which way a surface faces
     * rather than a picture of it, and decoded through a display curve every
     * one of them comes out wrong.
     */
    async setNormalDetailTextures(images, edge = null) {
      this.normalDetailLayers = images.length;
      return this._uploadArray(this.normalDetailArray, images, this.gl.RGBA8, edge);
    }

    /**
     * The game's own per-texel finish — what a `.kn5` calls `txMaps`.
     *
     * Not sRGB, and not a metallic-roughness map however much it looks like
     * one. What is in it, decoded over the 221 materials across the cars to
     * hand that bind one (`tools/maps_channels.js`): the red channel is the
     * level, varying on 175 of them; the green is a multiplier that 133 of the
     * 142 leaving it flat leave at exactly 1, which is what a multiplier's
     * default looks like; the blue is the red again, at a correlation of 0.994
     * and identical on 175 of 178, because the map is authored grey; and the
     * alpha carries nothing, being flat on 214 and sitting at exactly 1 or
     * exactly 0, which is what the two block formats give an unused channel.
     */
    async setAcMapsTextures(images, edge = null) {
      this.acMapsLayers = images.length;
      return this._uploadArray(this.acMapsArray, images, this.gl.RGBA8, edge);
    }

    /**
     * How big a layer of one of these arrays is.
     *
     * Every picture on a model is a layer of one array so the whole mesh is a
     * single draw call, and the layers of an array all have to be the same
     * size — so one size has to answer for a set of pictures that are not.
     * Asking for a fixed square was wrong at both ends: a body atlas written
     * at 4096 came back at a quarter of its width and a sixteenth of its
     * texels, which is a number plate you cannot read and a sponsor's name
     * that is a smear, and a 2048 by 512 strip was stretched to a square that
     * cost four times what the picture holds.
     *
     * So each axis is taken from the widest and the tallest picture in the
     * set, and the pair is halved until the whole array fits a budget. The
     * floor is the 1024 square this used to ask for unconditionally: a car
     * carrying a hundred pictures still gets exactly what it got before, and
     * only a set small enough to afford it is given more.
     */
    _layerSize(images) {
      const gl = this.gl;
      const cap = gl.getParameter(gl.MAX_TEXTURE_SIZE);
      const upTo = (n) => Math.min(cap, 2 ** Math.ceil(Math.log2(Math.max(1, n))));
      const widest = (most, image) => Math.max(most, image.width || 0);
      const tallest = (most, image) => Math.max(most, image.height || 0);
      let width = upTo(images.reduce(widest, 0));
      let height = upTo(images.reduce(tallest, 0));
      const floorWidth = Math.min(BASELINE_EDGE, width);
      const floorHeight = Math.min(BASELINE_EDGE, height);
      while (images.length * width * height > LAYER_BUDGET
        && (width > floorWidth || height > floorHeight)) {
        // The wider axis gives first, since that is where the waste is; a
        // square picture gives on both at once rather than turning oblong.
        if (width > height && width > floorWidth) width /= 2;
        else if (height > width && height > floorHeight) height /= 2;
        else {
          if (width > floorWidth) width /= 2;
          if (height > floorHeight) height /= 2;
        }
      }
      return [width, height];
    }

    async _uploadArray(target, images, internalFormat, edge = null) {
      const gl = this.gl;
      if (!images.length) { this.dirty = true; return; }

      // A caller naming a size means it, and gets a square of it; everything
      // else is measured off the pictures themselves.
      const square = edge && Math.min(edge, gl.getParameter(gl.MAX_TEXTURE_SIZE));
      const [width, height] = square ? [square, square] : this._layerSize(images);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, target);
      gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, internalFormat, width, height, images.length,
        0, gl.RGBA, gl.UNSIGNED_BYTE, null);

      /* Resized by the decoder rather than drawn through a 2D canvas.
       *
       * A canvas holds its pixels premultiplied, and unmultiplying at zero
       * alpha is a division by nothing: a texel that is fully transparent
       * comes back black and takes its colour with it. That is only a texel
       * nobody sees — until the material wearing it never asked for alpha at
       * all, and then it is the whole picture. A `.dds` written out of this
       * game routinely carries an alpha channel of nothing beside a colour
       * that matters: one Renault 5 Turbo has twenty-four of them, its seats,
       * its carpet, its dashboard and its interior plastic among them, and
       * every one drew as a black panel.
       *
       * `createImageBitmap` resizes without that, so long as it is told not to
       * premultiply — at every step, since one default anywhere in the chain
       * has already thrown the colour away by the time the next is asked.
       */
      for (let layer = 0; layer < images.length; layer++) {
        // eslint-disable-next-line no-await-in-loop -- one square at a time,
        // rather than every texture of a car resident at once.
        const bitmap = await createImageBitmap(images[layer], {
          resizeWidth: width,
          resizeHeight: height,
          resizeQuality: 'high',
          premultiplyAlpha: 'none',
          /* FBX texture space has V running upwards; turn the picture over
           * here rather than in the shader so the UVs stay as the file wrote
           * them.
           *
           * It has to be asked for *of the bitmap*. `UNPACK_FLIP_Y_WEBGL` is
           * what a canvas or an ImageData upload obeys, and an ImageBitmap
           * ignores it without a word — no error, no warning, every texture on
           * the car quietly upside down. */
          imageOrientation: 'flipY',
        });
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, target);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, layer, width, height, 1,
          gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
        bitmap.close();
      }

      gl.bindTexture(gl.TEXTURE_2D_ARRAY, target);
      gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.REPEAT);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
      this.dirty = true;
    }

    /**
     * Upload a mesh. Buffers are copied, so WASM memory may be reused after.
     *
     * `keepCamera` is for rebuilding what is already on screen — smoothing it,
     * say — where being thrown back to the default view would lose the very
     * thing the user was looking at.
     */
    setMesh(mesh, { keepCamera = false } = {}) {
      const gl = this.gl;
      // Anything already pending is not this upload's doing.
      while (gl.getError() !== gl.NO_ERROR) { /* drain */ }
      this.uploadError = null;
      this.uploadBytes = (mesh.positions.length + mesh.normals.length
        + mesh.materials.length + mesh.uvs.length + mesh.triangleCount * 3) * 4;
      gl.bindVertexArray(this.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.positionBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, mesh.positions, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.normalBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, mesh.normals, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.materialBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, mesh.materials, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.uvBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, mesh.uvs, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.partBuffer);
      gl.bufferData(gl.ARRAY_BUFFER,
        mesh.parts || new Float32Array(mesh.triangleCount * 3), gl.STATIC_DRAW);
      gl.bindVertexArray(null);
      const failed = gl.getError();
      if (failed !== gl.NO_ERROR || gl.isContextLost()) {
        this.uploadError = failed === gl.OUT_OF_MEMORY
          ? 'the graphics card could not find room for it'
          : (gl.isContextLost() ? 'the graphics context was lost'
            : `the graphics card refused it (0x${failed.toString(16)})`);
        if (this.onDrawFailure) this.onDrawFailure(this.uploadError, this.uploadBytes);
      }
      this.hasUv = mesh.hasUv;

      /* Which slot each triangle wears, for sorting them into solid and
       * see-through. Held by reference: this is the array the caller already
       * keeps for the scene it is showing. */
      this.meshMaterials = mesh.materials;
      this.orderStale = true;
      this.triangleCount = mesh.triangleCount;
      this.meshMin = mesh.min.slice();
      this.meshMax = mesh.max.slice();
      if (keepCamera) this.measure(mesh.min, mesh.max);
      else this.frame(mesh.min, mesh.max);
      // The sun's view of the scene only changes when the scene does.
      this.shadowStale = true;
      this.dirty = true;
    }

    clear() {
      this.triangleCount = 0;
      this.shadowReady = false;
      this.dirty = true;
    }

    /** Point the camera at a bounding box. */
    /** Where the model is and how big it is — which the floor and the sun's
     *  view need whether or not the camera moves. */
    measure(min, max) {
      this.modelCentre = [0, 1, 2].map((i) => (min[i] + max[i]) / 2);
      const size = [0, 1, 2].map((i) => Math.abs(max[i] - min[i]));
      this.baseRadius = Math.max(Math.hypot(size[0], size[1], size[2]) / 2, 1e-4);
      this._updateRadius();
      this.dirty = true;
    }

    /** How far the model reaches once the explode has moved its parts. */
    _updateRadius() {
      this.radius = this.baseRadius || this.radius || 1e-4;
      if (!(this.explode > 0) || !this.parts.length || !this.modelCentre) return;
      const centre = this.modelCentre;
      const min = [Infinity, Infinity, Infinity];
      const max = [-Infinity, -Infinity, -Infinity];
      for (const part of this.parts) {
        if (!part.min || !part.max || !part.centre) continue;
        for (let k = 0; k < 3; k++) {
          const shift = (part.centre[k] - centre[k]) * this.explode;
          if (part.min[k] + shift < min[k]) min[k] = part.min[k] + shift;
          if (part.max[k] + shift > max[k]) max[k] = part.max[k] + shift;
        }
      }
      if (!Number.isFinite(min[0])) return;
      // Measured from the centre the model is drawn around, which does not
      // move: it is what everything else moves away from.
      let reach = 0;
      for (let k = 0; k < 3; k++) {
        reach += Math.max(Math.abs(max[k] - centre[k]), Math.abs(centre[k] - min[k])) ** 2;
      }
      this.radius = Math.max(Math.sqrt(reach), this.baseRadius);
    }

    /** Point the camera at a bounding box. */
    frame(min, max) {
      this.measure(min, max);
      this.target = [0, 0, 0];
      this.distance = this.radius * 2.6;
      this.yaw = VIEW_YAW + this.heading * QUARTER_TURN;
      this.pitch = VIEW_PITCH;
      this.dirty = true;
    }

    setMode(mode) { this.mode = mode; this.dirty = true; }

    /** Which environment the model is shown in: sky, sun and clear colour. */
    setEnvironment(key) {
      const env = ENVIRONMENTS[key];
      if (!env) return;
      this.env = env;
      const d = env.sunDir;
      const length = Math.hypot(d[0], d[1], d[2]) || 1;
      this.sun = [d[0] / length, d[1] / length, d[2] / length];
      const values = {
        envZenith: env.zenith, envHorizon: env.horizon, envGround: env.ground,
        envSoftbox: env.softbox, sunColour: env.sun, sunDir: this.sun,
        envBounce: env.bounce, backdropTop: env.backdropTop,
        backdropBase: env.backdropBase,
      };
      const gl = this.gl;
      for (const [program, uniforms] of this._environmentPrograms()) {
        gl.useProgram(program);
        for (const name of Object.keys(values)) gl.uniform3fv(uniforms[name], values[name]);
      }
      gl.useProgram(null);
      gl.clearColor(env.backdrop[0], env.backdrop[1], env.backdrop[2], env.backdrop[3]);
      // The sun moved, so the ground shadow has to be cast again.
      this.shadowStale = true;
      this.dirty = true;
    }

    /** The programs that read the environment, each with its uniform map. */
    _environmentPrograms() {
      return [
        [this.program, this.uniforms],
        [this.backgroundProgram, this.backgroundUniforms],
        [this.groundProgram, this.groundUniforms],
      ];
    }

    /** How far apart to pull the parts: 0 is the model as it was built. */
    /**
     * Where the animation beside the car has moved each part to, or nothing at
     * all for a car standing as its file has it.
     *
     * *poses* is one entry per part, in the order they were given: `matrix` is
     * the difference between where the clip puts the part and where the file
     * had it, and `normal` is what turns the part's normals with it. A part
     * the clip says nothing about is a null, and is left where it is.
     *
     * Only the two matrices arrive here — working out which nodes a clip names
     * and composing the chain above them is the reader's job, and this is the
     * part of it that has to happen while somebody is dragging a slider.
     */
    setAnimation(poses) {
      const gl = this.gl;
      const list = Array.isArray(poses) ? poses : null;
      const on = !!(list && this.partCount && list.some(Boolean));
      if (!on && !this.animated) return;   // still still: nothing to upload
      this.animated = on;
      this.dirty = true;
      if (!on) return;
      // Six rows: three of the placement, three of what turns the normals.
      const data = new Float32Array(this.partCount * 24);
      for (let i = 0; i < this.partCount; i++) {
        const pose = list[i];
        const m = pose && pose.matrix;
        const n = pose && pose.normal;
        for (let row = 0; row < 3; row++) {
          const at = (this.partCount * row + i) * 4;
          /* Read out of a column-major matrix a row at a time, which is what
           * the shader dots against a point. */
          data[at] = m ? m[row] : (row === 0 ? 1 : 0);
          data[at + 1] = m ? m[4 + row] : (row === 1 ? 1 : 0);
          data[at + 2] = m ? m[8 + row] : (row === 2 ? 1 : 0);
          data[at + 3] = m ? m[12 + row] : 0;
          const to = (this.partCount * (row + 3) + i) * 4;
          data[to] = n ? n[row] : (row === 0 ? 1 : 0);
          data[to + 1] = n ? n[3 + row] : (row === 1 ? 1 : 0);
          data[to + 2] = n ? n[6 + row] : (row === 2 ? 1 : 0);
          data[to + 3] = 0;
        }
      }
      gl.bindTexture(gl.TEXTURE_2D, this.animTexture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, this.partCount, 6, 0,
        gl.RGBA, gl.FLOAT, data);
      gl.bindTexture(gl.TEXTURE_2D, null);
    }

    setExplode(amount) {
      const next = Math.max(0, Number(amount) || 0);
      if (next === this.explode) return;
      this.explode = next;
      // A scene pulled apart is a bigger scene: the floor spreads with it, and
      // so does the box the sun's view is fitted to.
      this._updateRadius();
      this.shadowStale = true;
      this.dirty = true;
    }

    /** Pick one part out on the model, or -1 for none. */
    setSelectedPart(index) {
      this.setSelectedParts(Number.isInteger(index) && index >= 0 ? [index] : []);
    }

    /**
     * Pick several parts out at once, the last of them the one picked.
     *
     * The line is drawn round the set rather than round each: two parts that
     * touch are ringed as one shape, which is what they are about to become.
     */
    setSelectedParts(indices) {
      const seen = new Set();
      const next = (indices || []).filter((index) => {
        if (!Number.isInteger(index) || index < 0 || index >= this.partCount) return false;
        if (seen.has(index)) return false;
        seen.add(index);
        return true;
      });
      const same = next.length === this.selectedParts.length
        && next.every((index, at) => index === this.selectedParts[at]);
      if (same) return;
      this.selectedParts = next;
      this.selectedPart = next.length ? next[next.length - 1] : -1;
      this._uploadPicked();
      this.dirty = true;
    }

    /** Hand the outline the list of what is picked, a byte a part. */
    _uploadPicked() {
      const gl = this.gl;
      if (!this.partCount) return;
      const data = new Uint8Array(this.partCount);
      for (const index of this.selectedParts) data[index] = 255;
      gl.bindTexture(gl.TEXTURE_2D, this.pickedTexture);
      // One byte a texel, so the row has no four-byte alignment to keep to.
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, this.partCount, 1, 0,
        gl.RED, gl.UNSIGNED_BYTE, data);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      gl.bindTexture(gl.TEXTURE_2D, null);
    }
    /** Pick a material group out on the model, or -1 for none. */
    setHighlight(group) {
      const next = Number.isInteger(group) ? group : -1;
      if (next === this.highlight) return;
      this.highlight = next;
      this.dirty = true;
    }
    setShowTextures(on) { this.showTextures = on; this.dirty = true; }
    setUpAxis(axis) {
      if (axis === this.upAxis) return;
      this.upAxis = axis;
      // Turning the model turns it under the sun as well.
      this.shadowStale = true;
      this.dirty = true;
    }

    /**
     * Mirror the mesh on any of its own axes — `[x, y, z]`, each true to flip.
     *
     * A mirror reverses which way round a triangle is wound, so what was the
     * front face is now the back and the model would be drawn inside out. One
     * mirror does that, and so does three; two cancel. `frontFace` says which
     * winding counts as the front, and switching it there leaves every pass
     * that culls — the shadow map, the see-through pass — asking for the same
     * side it always asked for.
     */
    setFlips(flips) {
      const next = [0, 1, 2].map((i) => ((flips || [])[i] ? -1 : 1));
      if (next.every((v, i) => v === this.flips[i])) return;
      this.flips = next;
      const mirrored = next[0] * next[1] * next[2] < 0;
      this.gl.frontFace(mirrored ? this.gl.CW : this.gl.CCW);
      this.shadowStale = true;
      this.dirty = true;
    }
    /**
     * Which way round the model is looked at, in quarter turns about the up
     * axis, taking effect now and on every reframing from here on.
     *
     * No file says which end of a model is its front. The axis declarations
     * come close, but they are a convention of the format rather than a
     * reading of the scene — every 3ds Max file says front is -Y whichever way
     * the artist actually laid the car out — so a model whose length runs
     * across that declaration opens showing whatever end happens to face the
     * camera. Turning it round is therefore a thing to be told, not guessed,
     * and unlike a mirror it is only a view: the export is unmoved.
     */
    setHeading(quarters) {
      const next = ((Math.round(Number(quarters) || 0) % 4) + 4) % 4;
      if (next === this.heading) return;
      // Turn what is on screen by the difference, so the view the user is
      // looking at swings round rather than jumping back to the default one.
      this.yaw += (next - this.heading) * QUARTER_TURN;
      this.heading = next;
      this.dirty = true;
    }

    setAutoRotate(on) { this.autoRotate = on; this.dirty = true; }
    setShowGround(on) { this.showGround = on !== false; this.dirty = true; }

    resetView() {
      this.yaw = VIEW_YAW + this.heading * QUARTER_TURN;
      this.pitch = VIEW_PITCH;
      this.distance = this.radius * 2.6;
      this.target = [0, 0, 0];
      this.dirty = true;
    }

    _bindInput() {
      const canvas = this.canvas;
      let dragging = null;
      let lastX = 0;
      let lastY = 0;

      canvas.addEventListener('pointerdown', (event) => {
        dragging = (event.button === 2 || event.shiftKey) ? 'pan' : 'orbit';
        lastX = event.clientX;
        lastY = event.clientY;
        canvas.setPointerCapture(event.pointerId);
      });
      canvas.addEventListener('pointermove', (event) => {
        if (!dragging) return;
        const dx = event.clientX - lastX;
        const dy = event.clientY - lastY;
        lastX = event.clientX;
        lastY = event.clientY;
        if (dragging === 'orbit') {
          this.yaw -= dx * 0.008;
          this.pitch = Math.max(-1.5533, Math.min(1.5533, this.pitch - dy * 0.008));
        } else {
          const scale = this.distance * 0.0016;
          this.target[0] -= dx * scale * Math.cos(this.yaw);
          this.target[2] += dx * scale * Math.sin(this.yaw);
          this.target[1] += dy * scale;
        }
        this.dirty = true;
      });
      const stop = (event) => {
        dragging = null;
        if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
      };
      canvas.addEventListener('pointerup', stop);
      canvas.addEventListener('pointercancel', stop);
      canvas.addEventListener('contextmenu', (event) => event.preventDefault());
      canvas.addEventListener('wheel', (event) => {
        event.preventDefault();
        const factor = Math.exp(event.deltaY * 0.0012);
        this.distance = Math.max(this.radius * 0.05, Math.min(this.radius * 40, this.distance * factor));
        this.dirty = true;
      }, { passive: false });
    }

    _resize() {
      const canvas = this.canvas;
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      const width = Math.max(1, Math.round(canvas.clientWidth * ratio));
      const height = Math.max(1, Math.round(canvas.clientHeight * ratio));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
        this.dirty = true;
      }
    }

    _loop() {
      this._resize();
      if (this.autoRotate && this.triangleCount) {
        this.yaw += 0.004;
        this.dirty = true;
      }
      if (this.dirty) {
        this.render();
        this.dirty = false;
      }
      this._frame++;
      requestAnimationFrame(this._loop);
    }

    /** Where the floor sits: under the model, along whichever axis is up. */
    _groundHeight() {
      if (!this.meshMin) return 0;
      const axis = this.upAxis === 'z' ? 2 : 1;
      // The model matrix centres the mesh, so its lowest point ends up here.
      let lowest = this.meshMin[axis];
      // Mirrored on the axis that points up, what hangs lowest is what stood
      // highest — otherwise the floor cuts through the model it stands under.
      let highest = this.meshMax[axis];
      // Pulled apart, the lowest part is not the one it was: the floor drops
      // to meet whichever piece now hangs the furthest down.
      if (this.explode > 0) {
        const centre = this.modelCentre || [0, 0, 0];
        for (const part of this.parts) {
          if (!part.min || !part.centre) continue;
          const shift = (part.centre[axis] - centre[axis]) * this.explode;
          if (part.min[axis] + shift < lowest) lowest = part.min[axis] + shift;
          if (part.max && part.max[axis] + shift > highest) highest = part.max[axis] + shift;
        }
      }
      const middle = (this.meshMin[axis] + this.meshMax[axis]) / 2;
      return this.flips[axis] < 0 ? middle - highest : lowest - middle;
    }

    /** Draw the model into the depth buffer, seen from the sun. */
    _renderShadowMap(model, shadowMatrix) {
      const gl = this.gl;
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowBuffer);
      gl.viewport(0, 0, this.shadowSize, this.shadowSize);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.useProgram(this.shadowProgram);
      gl.uniformMatrix4fv(this.shadowUniforms.shadowMatrix, false, shadowMatrix);
      gl.uniformMatrix4fv(this.shadowUniforms.model, false, model);
      this._bindParts(this.shadowUniforms);
      // Only back faces go in the map, which keeps a surface from shadowing
      // itself along every edge it faces the sun with.
      gl.cullFace(gl.FRONT);
      gl.bindVertexArray(this.vao);
      if (this.orderReady) {
        gl.drawElements(gl.TRIANGLES, this.opaqueTriangles * 3, gl.UNSIGNED_INT, 0);
      } else {
        gl.drawArrays(gl.TRIANGLES, 0, this.triangleCount * 3);
      }
      gl.bindVertexArray(null);
      gl.cullFace(gl.BACK);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      // The map is a different size from the canvas, so put the viewport back.
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
      this.shadowReady = true;
      this.shadowStale = false;
      this.shadowRenders++;
    }

    /**
     * The triangles sorted into the two halves of the scene, solid first.
     *
     * Which half a triangle is in is settled by its material and by nothing
     * else — that is what the shader's own test says — so it can be settled
     * once here rather than per fragment. What it buys is the sun's view of
     * the car: a depth map has no way to be partly shaded, so a windscreen
     * put into one is a windscreen that throws the shadow of a steel plate,
     * onto the floor and onto the cabin under it. Glass is left out of it.
     *
     * Left out whatever is being drawn, rather than only in the mode that
     * draws it see-through. The other modes are ways of looking at the model
     * and not claims about it, and a shadow that changed with the colour
     * scheme would have to be redrawn every time one was picked.
     *
     * The solid pass is not sorted and still reads the whole mesh: index
     * colours and clay hold every material opaque, so in those modes the
     * see-through half is drawn there and has to be reached.
     */
    _order() {
      const gl = this.gl;
      if (!this.orderStale) return this.orderReady;
      this.orderStale = false;
      this.orderReady = false;
      this.opaqueTriangles = 0;
      this.blendedTriangles = 0;
      const slots = this.blendedSlots;
      const materials = this.meshMaterials;
      if (!slots || !materials || !this.hasTransparency || !this.triangleCount) {
        return false;                    // nothing to separate: draw it all
      }
      const triangles = Math.min(this.triangleCount, (materials.length / 3) | 0);
      const seeThrough = (t) => {
        const slot = Math.round(materials[t * 3]);
        return slot >= 0 && slot < slots.length && slots[slot] === 1;
      };
      // Counted before it is filled, so the room is taken once and exactly.
      let blended = 0;
      for (let t = 0; t < triangles; t++) if (seeThrough(t)) blended++;
      if (!blended) return false;        // every triangle is solid after all
      const order = new Uint32Array(triangles * 3);
      let solidAt = 0;
      let blendedAt = (triangles - blended) * 3;
      for (let t = 0; t < triangles; t++) {
        const at = seeThrough(t) ? blendedAt : solidAt;
        order[at] = t * 3;
        order[at + 1] = t * 3 + 1;
        order[at + 2] = t * 3 + 2;
        if (seeThrough(t)) blendedAt += 3; else solidAt += 3;
      }
      gl.bindVertexArray(this.vao);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.orderBuffer);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, order, gl.STATIC_DRAW);
      gl.bindVertexArray(null);
      this.opaqueTriangles = triangles - blended;
      this.blendedTriangles = blended;
      this.orderReady = true;
      return true;
    }

    /** Hand a program the shadow map and where to look in it. */
    _bindShadow(uniforms, shadowMatrix, on) {
      const gl = this.gl;
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, this.shadowTexture);
      gl.uniform1i(uniforms.shadowMap, 2);
      gl.uniformMatrix4fv(uniforms.shadowMatrix, false, shadowMatrix);
      gl.uniform1f(uniforms.shadowTexel, 1 / this.shadowSize);
      gl.uniform1i(uniforms.shadowReady, on ? 1 : 0);
      gl.activeTexture(gl.TEXTURE0);
    }

    /** Where the model, the camera and the sun are: the same for every pass. */
    _camera() {
      const centre = this.modelCentre || [0, 0, 0];

      let model = identity();
      if (this.upAxis === 'z') model = zUpToYUp();
      // A mirrored axis is negated after the centring below, so the model
      // turns over about its own middle and stays where it was on screen.
      if (this.flips.some((f) => f < 0)) {
        const mirror = identity();
        mirror[0] = this.flips[0];
        mirror[5] = this.flips[1];
        mirror[10] = this.flips[2];
        model = multiply(model, mirror);
      }
      // Centre the model at the origin before the up-axis rotation.
      const translate = identity();
      translate[12] = -centre[0];
      translate[13] = -centre[1];
      translate[14] = -centre[2];
      model = multiply(model, translate);

      const eye = [
        this.target[0] + this.distance * Math.cos(this.pitch) * Math.sin(this.yaw),
        this.target[1] + this.distance * Math.sin(this.pitch),
        this.target[2] + this.distance * Math.cos(this.pitch) * Math.cos(this.yaw),
      ];
      const view = lookAt(eye, this.target, [0, 1, 0]);
      const modelView = multiply(view, model);
      const aspect = this.canvas.width / Math.max(this.canvas.height, 1);
      const near = Math.max(this.radius * 0.005, 1e-3);
      const projection = perspective(0.9, aspect, near, this.radius * 100 + 10);
      return {
        model,
        view,
        modelView,
        projection,
        toWorld: viewToWorld(view),
        shadowMatrix: this._shadowMatrix(),
      };
    }

    /**
     * Which part is under a point on the canvas, or -1.
     *
     * The scene is drawn again into a buffer of part numbers rather than
     * colours and one pixel is read back, so the answer accounts for whatever
     * the picture accounts for — the explode, the up axis, what is in front of
     * what — without a second copy of any of it.
     */
    pickPart(x, y) {
      const gl = this.gl;
      if (!this.triangleCount || !this.partCount) return -1;
      const ratio = this.canvas.width / Math.max(this.canvas.clientWidth, 1);
      const px = Math.round(x * ratio);
      const py = Math.round(y * ratio);
      if (px < 0 || py < 0 || px >= this.canvas.width || py >= this.canvas.height) return -1;

      this._ensureIdBuffer();

      const camera = this._camera();
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.pickBuffer);
      this._renderIds(camera);

      const pixel = new Uint8Array(4);
      gl.readPixels(px, this.canvas.height - 1 - py, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
      // The pick pass cleared to black; put the backdrop colour back so the
      // next frame clears to what the viewport is supposed to show.
      gl.clearColor(this.env.backdrop[0], this.env.backdrop[1],
        this.env.backdrop[2], this.env.backdrop[3]);
      // The picture was drawn over; put it back on the next frame.
      this.dirty = true;

      const id = pixel[0] | (pixel[1] << 8) | (pixel[2] << 16);
      return id > 0 && id <= this.partCount ? id - 1 : -1;
    }

    /* One part number a pixel, at the size of the canvas.
     *
     * Shared by the mouse and by the outline round what the mouse picked: both
     * want to know which part a pixel belongs to, and the answer accounts for
     * the explode, the up axis and what is in front of what without a second
     * copy of any of it.
     */
    _ensureIdBuffer() {
      const gl = this.gl;
      if (!this.pickBuffer || this.pickSize[0] !== this.canvas.width
        || this.pickSize[1] !== this.canvas.height) {
        if (this.pickBuffer) {
          gl.deleteFramebuffer(this.pickBuffer);
          gl.deleteTexture(this.pickTexture);
          gl.deleteRenderbuffer(this.pickDepth);
        }
        this.pickTexture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, this.pickTexture);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, this.canvas.width, this.canvas.height,
          0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        this.pickDepth = gl.createRenderbuffer();
        gl.bindRenderbuffer(gl.RENDERBUFFER, this.pickDepth);
        gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16,
          this.canvas.width, this.canvas.height);
        this.pickBuffer = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.pickBuffer);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D,
          this.pickTexture, 0);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER,
          this.pickDepth);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.bindTexture(gl.TEXTURE_2D, null);
        gl.bindRenderbuffer(gl.RENDERBUFFER, null);
        this.pickSize = [this.canvas.width, this.canvas.height];
      }
    }

    /** Draw the part numbers into whatever framebuffer is bound. */
    _renderIds(camera) {
      const gl = this.gl;
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.useProgram(this.pickProgram);
      gl.uniformMatrix4fv(this.pickUniforms.modelView, false, camera.modelView);
      gl.uniformMatrix4fv(this.pickUniforms.projection, false, camera.projection);
      this._bindParts(this.pickUniforms);
      gl.bindVertexArray(this.vao);
      // Both sides: a part seen through its own back face is still that part.
      gl.disable(gl.CULL_FACE);
      gl.drawArrays(gl.TRIANGLES, 0, this.triangleCount * 3);
      gl.enable(gl.CULL_FACE);
      gl.bindVertexArray(null);
    }

    render() {
      const gl = this.gl;
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      if (!this.triangleCount) return;

      /* Settled before anything else binds the array: hanging the element
       * buffer off it means binding it, and doing that in the middle of a
       * frame would take the attributes out from under the next draw. */
      this._order();

      const { model, view, modelView, projection, toWorld, shadowMatrix } = this._camera();

      // The sun's view of the model, redrawn only when the model changes —
      // orbiting the camera leaves the shadows exactly where they were.
      if (this.showGround && this.shadowStale) this._renderShadowMap(model, shadowMatrix);
      const shadowOn = this.showGround && this.shadowReady;

      // The environment first, behind everything, writing no depth.
      gl.useProgram(this.backgroundProgram);
      gl.uniformMatrix4fv(this.backgroundUniforms.invProjection, false,
        inversePerspective(projection));
      gl.uniformMatrix3fv(this.backgroundUniforms.viewToWorld, false, toWorld);
      gl.depthMask(false);
      gl.disable(gl.DEPTH_TEST);
      gl.bindVertexArray(this.backgroundVao);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindVertexArray(null);
      gl.enable(gl.DEPTH_TEST);
      gl.depthMask(true);

      // The floor the model stands on, and the shadow it drops onto it.
      if (this.showGround) {
        gl.useProgram(this.groundProgram);
        gl.uniformMatrix4fv(this.groundUniforms.modelView, false, view);
        gl.uniformMatrix4fv(this.groundUniforms.projection, false, projection);
        gl.uniform1f(this.groundUniforms.radius, this.radius * 6);
        gl.uniform1f(this.groundUniforms.height, this._groundHeight());
        this._bindShadow(this.groundUniforms, shadowMatrix, shadowOn);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.disable(gl.CULL_FACE);
        gl.bindVertexArray(this.groundVao);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
        gl.bindVertexArray(null);
        gl.enable(gl.CULL_FACE);
        gl.disable(gl.BLEND);
      }

      gl.useProgram(this.program);
      gl.uniformMatrix4fv(this.uniforms.model, false, model);
      this._bindShadow(this.uniforms, shadowMatrix, shadowOn);
      gl.uniformMatrix3fv(this.uniforms.viewToWorld, false, toWorld);
      gl.uniformMatrix4fv(this.uniforms.modelView, false, modelView);
      gl.uniformMatrix4fv(this.uniforms.projection, false, projection);
      gl.uniformMatrix3fv(this.uniforms.normalMatrix, false, normalMatrix(modelView));
      gl.uniform1i(this.uniforms.mode, this.mode);
      gl.uniform3f(this.uniforms.clayColour, 0.72, 0.73, 0.76);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.paletteTexture);
      gl.uniform1i(this.uniforms.palette, 0);
      gl.uniform1i(this.uniforms.paletteSize, this.paletteSize);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.textureArray);
      gl.uniform1i(this.uniforms.textures, 1);
      gl.activeTexture(gl.TEXTURE4);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.finishArray);
      gl.uniform1i(this.uniforms.finish, 4);
      gl.activeTexture(gl.TEXTURE5);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.bumpArray);
      gl.uniform1i(this.uniforms.bump, 5);
      gl.activeTexture(gl.TEXTURE6);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.detailArray);
      gl.uniform1i(this.uniforms.detail, 6);
      gl.activeTexture(gl.TEXTURE7);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.glowArray);
      gl.uniform1i(this.uniforms.glow, 7);
      gl.activeTexture(gl.TEXTURE8);
      gl.bindTexture(gl.TEXTURE_2D, this.lightTexture);
      gl.uniform1i(this.uniforms.lights, 8);
      gl.activeTexture(gl.TEXTURE9);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.normalDetailArray);
      gl.uniform1i(this.uniforms.normalDetail, 9);
      gl.activeTexture(gl.TEXTURE10);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.acMapsArray);
      gl.uniform1i(this.uniforms.acMaps, 10);
      gl.uniform1i(this.uniforms.lightCount, this.lightsOn ? this.lightCount : 0);
      gl.uniform1i(this.uniforms.lightsOn, this.lightsOn ? 1 : 0);
      gl.uniform1i(this.uniforms.shaders, this.acShaders ? 1 : 0);
      gl.activeTexture(gl.TEXTURE0);
      // Any kind of map counts: a material can carry a bump or a metallic-roughness
      // map and no picture at all, and turning textures off has to turn the
      // whole of what they say off with them.
      gl.uniform1i(this.uniforms.useTextures,
        ((this.textureLayers > 0 || this.finishLayers > 0 || this.bumpLayers > 0
          || this.detailLayers > 0 || this.glowLayers > 0 || this.acMapsLayers > 0
          || this.normalDetailLayers > 0)
          && this.hasUv && this.showTextures !== false) ? 1 : 0);
      gl.uniform1f(this.uniforms.opaqueLimit, OPAQUE);
      gl.uniform1i(this.uniforms.highlight,
        Number.isInteger(this.highlight) ? this.highlight : -1);
      gl.uniform1i(this.uniforms.selected, this.selectedPart);
      this._bindParts(this.uniforms);

      gl.bindVertexArray(this.vao);
      const vertices = this.triangleCount * 3;
      // Solid surfaces first, so anything blended over them tests against a
      // finished depth buffer.
      gl.uniform1i(this.uniforms.pass, 0);
      // Named whether or not a lens is drawn: left at unit nought it would
      // share one with the palette, and nothing is thrown until it is filled.
      gl.uniform1i(this.uniforms.behind, 12);
      gl.uniform2f(this.uniforms.bend, 0, 0);
      gl.drawArrays(gl.TRIANGLES, 0, vertices);

      // Then the see-through half, back faces before front so the far side of
      // a windscreen is laid down before the near side blends over it. Depth
      // is read but not written: two sheets of glass must not hide each other.
      if (this.hasTransparency && this.mode === 0) {
        gl.uniform1i(this.uniforms.pass, 1);
        gl.enable(gl.BLEND);
        // Premultiplied: the shader hands back a colour already multiplied by
        // its own coverage, so a material can write no coverage and be added.
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.depthMask(false);
        // Its own half where that is known, the whole mesh where it is not.
        const from = this.opaqueTriangles * 3 * 4;
        const only = this.blendedTriangles * 3;
        const lens = this.hasLens && this.showTextures !== false;
        const draw = () => {
          if (lens) this._behindGlass(projection);
          if (this.orderReady) gl.drawElements(gl.TRIANGLES, only, gl.UNSIGNED_INT, from);
          else gl.drawArrays(gl.TRIANGLES, 0, vertices);
        };
        gl.cullFace(gl.FRONT);
        draw();
        gl.cullFace(gl.BACK);
        draw();
        gl.depthMask(true);
        gl.disable(gl.BLEND);
      }
      gl.bindVertexArray(null);
      this._outlineSelected();
    }

    /* Keep the frame as it stands, for the lenses about to be drawn over it.
     *
     * Taken before each half of the glass rather than once: the far side of a
     * lamp is laid down first, and the near side is looked through at it. Only
     * asked for where a material is a lens at all, so a car without one costs
     * what it did.
     *
     * The canvas has no alpha, so the copy has none either — asking for one is
     * an error rather than a channel of ones, and leaves the texture empty. */
    _behindGlass(projection) {
      const gl = this.gl;
      const width = gl.drawingBufferWidth;
      const height = gl.drawingBufferHeight;
      gl.activeTexture(gl.TEXTURE12);
      if (!this.behindTexture) {
        this.behindTexture = gl.createTexture();
        this.behindSize = [0, 0];
        gl.bindTexture(gl.TEXTURE_2D, this.behindTexture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      }
      gl.bindTexture(gl.TEXTURE_2D, this.behindTexture);
      if (this.behindSize[0] !== width || this.behindSize[1] !== height) {
        gl.copyTexImage2D(gl.TEXTURE_2D, 0, gl.RGB, 0, 0, width, height, 0);
        this.behindSize = [width, height];
      } else {
        gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, width, height);
      }
      gl.activeTexture(gl.TEXTURE0);
      // From a length on the model to a share of the frame, at unit depth.
      const reach = this.radius * LENS_THROW * 0.5;
      gl.uniform2f(this.uniforms.bend, projection[0] * reach, projection[5] * reach);
    }

    /* The line round the part picked with the mouse.
     *
     * Two passes and both of them only while something is picked: the part
     * numbers into their own buffer, then one screen's worth of pixels asking
     * which of them are just outside the picked ones. Nothing is drawn at all
     * with nothing selected, which is the ordinary case.
     *
     * The numbers have to be redrawn each frame rather than kept, since
     * orbiting the camera moves every one of them; it is the same pass the
     * mouse already runs on a click, and it is cheaper than the shadow map
     * beside it.
     */
    _outlineSelected() {
      const gl = this.gl;
      if (!this.selectedParts.length || !this.triangleCount || !this.partCount) return;
      /* The same camera the mouse is picked through, asked for the same way.
       * That is what makes the line sit on the part rather than near it: the
       * numbers and the picture have to be drawn from one view. */
      const camera = this._camera();
      this._ensureIdBuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.pickBuffer);
      this._renderIds(camera);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      // The numbers pass cleared to black; put the backdrop back for the next
      // frame's clear, as the mouse's own use of it does.
      gl.clearColor(this.env.backdrop[0], this.env.backdrop[1],
        this.env.backdrop[2], this.env.backdrop[3]);
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);

      gl.useProgram(this.outlineProgram);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.pickTexture);
      gl.uniform1i(this.outlineUniforms.ids, 0);
      gl.uniform2f(this.outlineUniforms.texel,
        1 / this.canvas.width, 1 / this.canvas.height);
      // The pick pass writes a part's number one higher than its index, so
      // that nought can mean the background; the list is read at that index.
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.pickedTexture);
      gl.uniform1i(this.outlineUniforms.picked, 1);
      gl.uniform1f(this.outlineUniforms.partCount, this.partCount);
      /* Wide enough to read on a high-density display, where a line one pixel
       * across is a line half a pixel across as far as the eye is concerned.
       * Scaled by what the canvas is drawn at rather than by what it is shown
       * at, since the buffer is the first of those. */
      const ratio = this.canvas.width / Math.max(this.canvas.clientWidth, 1);
      gl.uniform1f(this.outlineUniforms.width,
        Math.max(1, Math.round(OUTLINE_WIDTH * ratio)));
      gl.uniform3f(this.outlineUniforms.colour, ...OUTLINE_COLOUR);

      // Over the picture, and reading no depth: the line is a mark on the
      // screen rather than a thing in the scene.
      gl.disable(gl.DEPTH_TEST);
      gl.depthMask(false);
      gl.bindVertexArray(this.backgroundVao);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindVertexArray(null);
      gl.depthMask(true);
      gl.enable(gl.DEPTH_TEST);
      gl.bindTexture(gl.TEXTURE_2D, null);
    }
  }

  return { Viewer, GRAIN_FLOOR, GRAIN_CEILING };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = FbxViewer;
