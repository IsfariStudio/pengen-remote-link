// The displays, arranged as on the computer, in its own unit (points). Zooming in follows the pointer.

const CLOSEST = 3; // px per point
const MARGIN = 0.25; // of the visible part, kept between the pointer and the edge

export class Stage {
  constructor(area, element) {
    this.area = area;
    this.element = element;
    this.reset();
    new ResizeObserver(() => this.place()).observe(area);
  }

  reset() {
    this.screens = [];
    this.element.replaceChildren();
    this.drawn = false;
    this.pointer = undefined;
    this.zoomed = 1;
    this.scale = 1;
    this.x = this.y = 0;
  }

  show(displays) {
    if (JSON.stringify(displays) === JSON.stringify(this.screens.map((s) => s.display))) return;
    this.left = Math.min(...displays.map((d) => d.x));
    this.top = Math.min(...displays.map((d) => d.y));
    this.width = Math.max(...displays.map((d) => d.x + d.width)) - this.left;
    this.height = Math.max(...displays.map((d) => d.y + d.height)) - this.top;
    this.screens = displays.map((display, i) => {
      const canvas = document.createElement('canvas');
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', displays.length > 1 ? `Screen ${i + 1} of the computer` : 'Screen of the computer');
      Object.assign(canvas.style, { left: `${display.x - this.left}px`, top: `${display.y - this.top}px`, width: `${display.width}px`, height: `${display.height}px` });
      return { display, canvas };
    });
    this.element.replaceChildren(...this.screens.map((s) => s.canvas));
    this.zoomed = 1;
    this.place();
  }

  draw(index, frame) {
    const { displayWidth: width, displayHeight: height } = frame;
    // Versions before 0.4.0 say nothing about the display.
    if (!this.screens.length) this.show([{ x: 0, y: 0, width, height }]);
    const canvas = this.screens[index]?.canvas;
    if (!canvas) return;
    if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
    canvas.getContext('2d').drawImage(frame, 0, 0);
    this.drawn = true;
  }

  get size() {
    return this.screens.map(({ canvas }) => `${canvas.width}×${canvas.height}`).join(' + ');
  }

  // Keeps the place between the fingers where it is.
  zoom(factor, x, y) {
    const box = this.area.getBoundingClientRect();
    const [ax, ay] = [x - box.left, y - box.top];
    const before = this.scale;
    this.zoomed = Math.max(1, Math.min(this.zoomed * factor, Math.max(1, CLOSEST / this.fit())));
    const ratio = (this.fit() * this.zoomed) / before;
    this.x = ax - (ax - this.x) * ratio;
    this.y = ay - (ay - this.y) * ratio;
    this.place();
  }

  follow(x, y) {
    this.pointer = [x - this.left, y - this.top];
    this.place(true);
  }

  fit() {
    return Math.min(this.area.clientWidth / this.width, this.area.clientHeight / this.height);
  }

  place(follow = false) {
    const { clientWidth: w, clientHeight: h } = this.area;
    if (!this.screens.length || !w || !h) return;
    const resized = w !== this.w || h !== this.h;
    [this.w, this.h] = [w, h];
    this.scale = this.fit() * this.zoomed;
    const axis = (offset, size, room, pointer) => {
      const full = size * this.scale;
      if (full <= room) return (room - full) / 2;
      if (pointer !== undefined && (follow || resized)) {
        const at = pointer * this.scale;
        offset = Math.min(Math.max(offset, room * MARGIN - at), room * (1 - MARGIN) - at);
      }
      return Math.min(0, Math.max(offset, room - full));
    };
    this.x = axis(this.x, this.width, w, this.pointer?.[0]);
    this.y = axis(this.y, this.height, h, this.pointer?.[1]);
    this.element.style.transform = `translate(${this.x}px, ${this.y}px) scale(${this.scale})`;
  }
}
