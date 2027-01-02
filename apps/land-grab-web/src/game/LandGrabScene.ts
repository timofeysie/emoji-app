import Phaser from "phaser";
import { AVATAR_SIZE, chainPositions, CHAIN_TRAIL_ALPHA, createDefaultAvatar, type AvatarGrid, type Vec2 } from "@emoji-app/land-grab-core";
import { colorToHex, type BoardPlayer, type BoardView } from "./boardView";

/** Board cell size, in world units (CSS px at zoom 1). */
export const CELL_SIZE = 22;
/** Longest edge of the lower-left overview map, in screen pixels. */
const MINIMAP_MAX_SIZE = 140;
const MINIMAP_MARGIN = 12;
/** Fixed on-screen size for player/bot avatars on the minimap, regardless of world size. */
const MINIMAP_AVATAR_SCREEN_SIZE = 8;
const AVATAR_TEXTURE_KEY_PREFIX = "land-grab-avatar";
/** Physical pixels per avatar cell in the baked texture — kept blocky/crisp rather than smoothed on scale-up. */
const AVATAR_TEXTURE_PIXEL_SIZE = 4;

/** Work to repeat on the scene's clock, which stops while the browser tab is hidden. */
export interface SceneTimer {
  everyMs: number;
  run: () => void;
}

interface Slide {
  from: Vec2;
  to: Vec2;
  startedAt: number;
}

/**
 * Draws a `BoardView`, and nothing else: it knows no rules, and doesn't know
 * whether the view came from offline practice or the server.
 */
export class LandGrabScene extends Phaser.Scene {
  private graphics: Phaser.GameObjects.Graphics | null = null;
  /** Each living player's avatar, by player id. */
  private headMarkers = new Map<string, Phaser.GameObjects.Image>();
  /** Boats gliding to the cell they are on now. Used only with `slideMs`. */
  private slides = new Map<string, Slide>();
  /** Serialized avatar grids keyed by player id, so unchanged textures are reused each tick. */
  private bakedAvatarSignatures: Record<string, string> = {};
  private chainMarkers: Phaser.GameObjects.GameObject[] = [];
  /** The lower-left overview camera, `null` when the main camera already shows the whole board. */
  private minimapCamera: Phaser.Cameras.Scene2D.Camera | null = null;
  /**
   * Invisible follow target for the main camera. Moved to the followed player's exact head
   * position once per tick; the camera itself lerps toward it every render frame (via
   * `startFollow`), which is what turns the once-per-tick cell jump into a smooth glide.
   */
  private cameraTarget: Phaser.GameObjects.Zone | null = null;
  /** World units per minimap screen pixel — used to size the fixed-screen-size player avatars. */
  private minimapZoom = 1;
  /** Player/bot avatars drawn only for the minimap (the normal head markers are too small to read at that zoom). */
  private minimapMarkers: Phaser.GameObjects.GameObject[] = [];

  constructor(
    private view: BoardView,
    /** The player the camera follows. `null` shows the whole board instead, for someone watching. */
    private readonly followId: string | null,
    private readonly timer?: SceneTimer,
    private readonly slideMs = 0,
  ) {
    super("land-grab");
  }

  create() {
    this.graphics = this.add.graphics();
    this.setupCameras();
    this.draw();
    if (this.timer) {
      this.time.addEvent({ delay: this.timer.everyMs, loop: true, callback: this.timer.run });
    }
  }

  /** Draw this view now, or as soon as Phaser has started. */
  show(view: BoardView) {
    this.view = view;
    if (this.graphics) this.draw();
  }

  /** Every frame: move the gliding boats along. Everything else only changes in `draw`. */
  override update() {
    for (const [id, slide] of this.slides) {
      const { row, col } = this.slidePosition(slide);
      this.headMarkers.get(id)?.setPosition((col + 0.5) * CELL_SIZE, (row + 0.5) * CELL_SIZE);
    }
  }

  /** Where to draw a boat now, starting a glide if it has moved on. The followed boat is never held back. */
  private slideTo({ id, head }: BoardPlayer): Vec2 {
    if (this.slideMs === 0 || id === this.followId) return head;
    let slide = this.slides.get(id);
    const moved = slide ? Math.abs(slide.to.row - head.row) + Math.abs(slide.to.col - head.col) : Infinity;
    if (!slide || moved > 0) {
      // Further than one step is a new start or missed ticks: go straight there.
      slide = { from: slide && moved === 1 ? this.slidePosition(slide) : head, to: head, startedAt: performance.now() };
      this.slides.set(id, slide);
    }
    return this.slidePosition(slide);
  }

  private slidePosition({ from, to, startedAt }: Slide): Vec2 {
    const done = Math.min(1, (performance.now() - startedAt) / this.slideMs);
    return { row: from.row + (to.row - from.row) * done, col: from.col + (to.col - from.col) * done };
  }

  /** Constrain the main camera to the board and add the lower-left overview camera. Runs once, before the first draw. */
  private setupCameras() {
    const { view } = this;
    const cell = CELL_SIZE;
    const worldWidth = view.colCount * cell;
    const worldHeight = view.rowCount * cell;

    const followed = view.players.find((player) => player.id === this.followId);
    if (!followed) {
      // Nobody to follow: show the whole board, which needs no minimap.
      const main = this.cameras.main;
      main.setZoom(Math.min(this.scale.width / worldWidth, this.scale.height / worldHeight));
      main.centerOn(worldWidth / 2, worldHeight / 2);
      this.addFieldBorder(worldWidth, worldHeight);
      return;
    }

    const aspect = worldWidth / worldHeight;
    const mmWidth = aspect >= 1 ? MINIMAP_MAX_SIZE : Math.round(MINIMAP_MAX_SIZE * aspect);
    const mmHeight = aspect >= 1 ? Math.round(MINIMAP_MAX_SIZE / aspect) : MINIMAP_MAX_SIZE;
    const x = MINIMAP_MARGIN;
    const y = this.scale.height - mmHeight - MINIMAP_MARGIN;

    // Pad the camera's scroll bounds out past the true world edge, on every side, by more
    // than the minimap's footprint. Phaser clamps the main camera to stay within its bounds,
    // so without this a player hugging (say) the bottom-left corner gets pinned flush against
    // the viewport's bottom-left corner too — exactly where the minimap overlay sits, hiding
    // them under it. The padded strip beyond the edge draws nothing (same background color as
    // the board, so it reads as more board, not a visible seam), which is what lets the camera
    // keep backing off and giving the player breathing room as they approach any edge.
    const edgePadding = Math.max(mmWidth, mmHeight) + MINIMAP_MARGIN * 2;
    this.cameras.main.setBounds(
      -edgePadding,
      -edgePadding,
      worldWidth + edgePadding * 2,
      worldHeight + edgePadding * 2,
    );

    this.minimapZoom = mmWidth / worldWidth;
    const minimap = this.cameras.add(x, y, mmWidth, mmHeight);
    minimap.setZoom(this.minimapZoom);
    minimap.centerOn(worldWidth / 2, worldHeight / 2);
    minimap.setBackgroundColor(0x0f172a);
    this.minimapCamera = minimap;

    // Outlines the world edge, in world space, so it sits right at the minimap's frame —
    // it also reads as the minimap panel's own border, since the minimap is zoomed to fit
    // the world exactly. Drawn only by the minimap camera: the minimap is added after the
    // main camera, so it renders on top and a screen-space border under it (main camera,
    // scroll-factor 0) would just get painted over by the minimap's own background fill.
    const minimapBorderWidth = 2 / this.minimapZoom;
    const minimapInset = minimapBorderWidth / 2;
    const minimapBorder = this.add.graphics();
    minimapBorder.lineStyle(minimapBorderWidth, 0x64748b, 0.9);
    minimapBorder.strokeRect(
      minimapInset,
      minimapInset,
      worldWidth - minimapInset * 2,
      worldHeight - minimapInset * 2,
    );
    this.cameras.main.ignore(minimapBorder);

    // Same outline again in the main view — the camera bounds are padded past the true edge
    // (see `edgePadding` above) so a player near the edge can see blank space beyond it, and
    // without a line marking the actual boundary that blank strip just reads as more board.
    // Drawn only by the main camera; the minimap already has its own copy above.
    minimap.ignore(this.addFieldBorder(worldWidth, worldHeight));

    const startX = followed.head.col * cell + cell / 2;
    const startY = followed.head.row * cell + cell / 2;
    this.cameraTarget = this.add.zone(startX, startY, 1, 1);
    // Lerp toward the target every render frame instead of snapping to it once per tick —
    // that's what turns the once-per-tick cell jump into a smooth glide.
    this.cameras.main.startFollow(this.cameraTarget, false, 0.12, 0.12);
  }

  private addFieldBorder(worldWidth: number, worldHeight: number): Phaser.GameObjects.Graphics {
    const border = this.add.graphics();
    border.lineStyle(2, 0x64748b, 0.9);
    border.strokeRect(1, 1, worldWidth - 2, worldHeight - 2);
    return border;
  }

  /** (Re)bake one player's grid, skipping the redraw when their avatar has not changed. */
  private ensureAvatarTexture({ id: playerId, avatar, color: playerColor }: BoardPlayer): string {
    const grid: AvatarGrid = avatar ?? createDefaultAvatar(colorToHex(playerColor));
    const textureKey = `${AVATAR_TEXTURE_KEY_PREFIX}:${playerId}`;
    const signature = grid.join(",");
    if (this.bakedAvatarSignatures[playerId] === signature && this.textures.exists(textureKey)) {
      return textureKey;
    }
    this.bakedAvatarSignatures[playerId] = signature;
    const side = AVATAR_SIZE * AVATAR_TEXTURE_PIXEL_SIZE;
    if (this.textures.exists(textureKey)) this.textures.remove(textureKey);
    const canvasTexture = this.textures.createCanvas(textureKey, side, side)!;
    canvasTexture.setFilter(Phaser.Textures.FilterMode.NEAREST);
    const ctx = canvasTexture.getContext();
    for (let row = 0; row < AVATAR_SIZE; row++) {
      for (let col = 0; col < AVATAR_SIZE; col++) {
        const color = grid[row * AVATAR_SIZE + col];
        if (!color) continue;
        ctx.fillStyle = color;
        ctx.fillRect(col * AVATAR_TEXTURE_PIXEL_SIZE, row * AVATAR_TEXTURE_PIXEL_SIZE, AVATAR_TEXTURE_PIXEL_SIZE, AVATAR_TEXTURE_PIXEL_SIZE);
      }
    }
    canvasTexture.refresh();
    return textureKey;
  }

  private draw() {
    const g = this.graphics;
    if (!g) return;
    const { rowCount, colCount, grid, players, chains, headHistory } = this.view;
    const cell = CELL_SIZE;
    const playersById = new Map(players.map((player) => [player.id, player]));
    const alive = players.filter((player) => player.alive);

    const followed = this.followId === null ? undefined : playersById.get(this.followId);
    if (followed) {
      this.cameraTarget?.setPosition(followed.head.col * cell + cell / 2, followed.head.row * cell + cell / 2);
    }

    g.clear();
    g.fillStyle(0x0f172a, 1);
    g.fillRect(0, 0, colCount * cell, rowCount * cell);
    for (let row = 0; row < rowCount; row++) {
      for (let col = 0; col < colCount; col++) {
        const cellState = grid[row][col];
        if (cellState.kind === "neutral") continue;
        const color = playersById.get(cellState.playerId)?.color ?? 0xffffff;
        g.fillStyle(color, cellState.kind === "territory" ? 0.9 : 0.4);
        g.fillRect(col * cell, row * cell, cell, cell);
      }
    }

    for (const marker of this.chainMarkers) marker.destroy();
    this.chainMarkers = [];
    for (const player of alive) {
      const chain = chains[player.id] ?? [];
      chainPositions(headHistory[player.id] ?? [], chain.length).forEach((pos, i) => {
        const captured = playersById.get(chain[i]);
        if (!captured) return;
        const marker = this.addAvatar(captured, pos, cell * 0.5);
        marker.setAlpha(CHAIN_TRAIL_ALPHA);
        this.chainMarkers.push(marker);
      });
    }

    for (const marker of this.headMarkers.values()) marker.destroy();
    this.headMarkers = new Map(
      alive.map((player) => [player.id, this.addAvatar(player, this.slideTo(player), cell * 0.9)]),
    );

    for (const marker of this.minimapMarkers) marker.destroy();
    this.minimapMarkers = [];
    if (this.minimapCamera) {
      const worldSize = MINIMAP_AVATAR_SCREEN_SIZE / this.minimapZoom;
      this.minimapMarkers = alive.map((player) => this.addAvatar(player, player.head, worldSize));
      this.cameras.main.ignore(this.minimapMarkers);
    }
  }

  /** One player's avatar, centered on a cell. */
  private addAvatar(player: BoardPlayer, at: { row: number; col: number }, size: number): Phaser.GameObjects.Image {
    const x = at.col * CELL_SIZE + CELL_SIZE / 2;
    const y = at.row * CELL_SIZE + CELL_SIZE / 2;
    return this.add.image(x, y, this.ensureAvatarTexture(player)).setDisplaySize(size, size);
  }
}
