// x-cast -- terminal recording and playback on x-lang
//
// web/cast-player.js -- a frame file played in a page
//
// @author Jon Ruttan
// @copyright 2026 Jon Ruttan
// @license MIT No Attribution (MIT-0)
//
// A frame file (lib/cast/frames.x) holds the rows that changed at each
// moment, already rendered: this paints them and keeps the time.  It
// reads no escape sequence.
//
// A page gives it a div of the class x-cast whose data-src names the
// frame file, and loads this script after it.  The frames can sit in
// the page instead, in a script element of type application/json
// inside the div.  data-autoplay starts it, data-loop starts it again
// at its end, data-speed sets its pace and data-poster the second it
// shows before it is played.
//
// A screen wider than the column the div sits in is drawn in smaller
// type, so that it fits.
//
// `render --page` writes this file inside a script element, so no
// closing script tag may be written in it, in a comment or a string.
(function () {
  'use strict';

  var BOLD = 1, DIM = 2, ITALICS = 4, UNDERSCORE = 8, REVERSE = 32, HIDDEN = 64, STRIKE = 128;
  var SPEEDS = [0.5, 1, 2, 4];

  // A colour of a style as CSS: null is the terminal's own, a number
  // one of the sixteen the stylesheet names, a string itself.
  function colour(c, own) {
    if (c === null) { return own; }
    return typeof c === 'number' ? 'var(--x-cast-c' + c + ')' : c;
  }

  // A style, [FLAGS, FOREGROUND, BACKGROUND], as an element's CSS text;
  // '' for the plain one.
  function css(style) {
    var flags = style[0], fg = style[1], bg = style[2], out = [], lines = [];
    if (flags & REVERSE) {
      out.push('color:' + colour(bg, 'var(--x-cast-bg)'));
      out.push('background:' + colour(fg, 'var(--x-cast-fg)'));
    } else {
      if (fg !== null) { out.push('color:' + colour(fg)); }
      if (bg !== null) { out.push('background:' + colour(bg)); }
    }
    if (flags & BOLD) { out.push('font-weight:bold'); }
    if (flags & DIM) { out.push('opacity:0.6'); }
    if (flags & ITALICS) { out.push('font-style:italic'); }
    if (flags & UNDERSCORE) { lines.push('underline'); }
    if (flags & STRIKE) { lines.push('line-through'); }
    if (lines.length) { out.push('text-decoration:' + lines.join(' ')); }
    if (flags & HIDDEN) { out.push('visibility:hidden'); }
    return out.join(';');
  }

  function clock(ms) {
    var s = Math.floor(ms / 1000);
    return Math.floor(s / 60) + ':' + (s % 60 < 10 ? '0' : '') + (s % 60);
  }

  function element(tag, name, parent) {
    var e = document.createElement(tag);
    if (name) { e.className = name; }
    if (parent) { parent.appendChild(e); }
    return e;
  }

  function Player(root, file) {
    var self = this;
    this.root = root;
    this.frames = file.frames;
    this.styles = file.styles.map(css);
    this.duration = file.duration;
    this.first = [file.cols, file.rows];
    this.speed = Number(root.getAttribute('data-speed')) || 1;
    this.loop = root.hasAttribute('data-loop');
    this.playing = false;
    this.time = 0;         // the recording's time shown, in milliseconds
    this.next = 0;         // the first frame not yet applied
    this.model = [];       // each row's runs, as its last frame gave them
    this.dirty = {};       // the rows to paint

    root.textContent = '';
    root.tabIndex = 0;
    this.screen = element('pre', 'x-cast-screen', root);
    this.screen.setAttribute('role', 'img');
    this.screen.setAttribute('aria-label', root.getAttribute('aria-label') || 'Terminal recording');
    this.cursor = element('span', 'x-cast-cursor');
    var bar = element('div', 'x-cast-bar', root);
    this.button = element('button', 'x-cast-play', bar);
    this.button.type = 'button';
    this.seek = element('input', 'x-cast-seek', bar);
    this.seek.type = 'range';
    this.seek.min = 0;
    this.seek.max = Math.max(this.duration, 1);
    this.seek.step = 1;
    this.seek.setAttribute('aria-label', 'Position');
    this.label = element('span', 'x-cast-time', bar);
    this.pace = element('button', 'x-cast-speed', bar);
    this.pace.type = 'button';
    this.pace.setAttribute('aria-label', 'Speed');

    this.button.addEventListener('click', function () { self.toggle(); });
    this.screen.addEventListener('click', function () { self.toggle(); });
    this.pace.addEventListener('click', function () {
      var i = SPEEDS.indexOf(self.speed);
      self.setSpeed(SPEEDS[(i + 1) % SPEEDS.length]);
    });
    this.seek.addEventListener('input', function () { self.jump(Number(self.seek.value)); });
    root.addEventListener('keydown', function (e) {
      if (e.target !== root && e.target !== self.screen) { return; }
      if (e.key === ' ') { e.preventDefault(); self.toggle(); }
      if (e.key === 'ArrowRight') { e.preventDefault(); self.jump(Math.min(self.duration, self.time + 5000)); }
      if (e.key === 'ArrowLeft') { e.preventDefault(); self.jump(Math.max(0, self.time - 5000)); }
    });
    window.addEventListener('resize', function () { self.fit(); });

    this.setSpeed(this.speed);
    this.setPlaying(false);
    this.reset();
    this.jump((Number(root.getAttribute('data-poster')) || 0) * 1000);
    var still = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (root.hasAttribute('data-autoplay') && !still) { this.play(); }
  }

  // The screen as it is before the first frame: blank, at the file's size.
  Player.prototype.reset = function () {
    this.next = 0;
    this.at = [0, 0];
    this.resize(this.first[0], this.first[1]);
  };

  Player.prototype.resize = function (cols, rows) {
    var old = this.model, r;
    this.cols = cols;
    this.rows = rows;
    this.model = [];
    this.screen.textContent = '';
    this.screen.style.setProperty('--x-cast-cols', cols);
    this.screen.style.setProperty('--x-cast-rows', rows);
    this.lines = [];
    for (r = 0; r < rows; r += 1) {
      this.model.push(this.next === 0 ? [] : old[r] || []);
      this.lines.push(element('div', 'x-cast-row', this.screen));
      this.dirty[r] = true;
    }
    this.screen.appendChild(this.cursor);
    this.fit();
  };

  // The type made smaller when the screen is wider than the room the
  // root's parent leaves it, and the stylesheet's own size otherwise.
  // Every length of the screen is in the type's units, so its width
  // follows the size.
  Player.prototype.fit = function () {
    var parent = this.root.parentNode, own, room, wide;
    this.root.style.fontSize = '';
    if (!parent || !parent.clientWidth) { return; }
    own = getComputedStyle(parent);
    room = parent.clientWidth - parseFloat(own.paddingLeft) - parseFloat(own.paddingRight);
    wide = this.screen.offsetWidth;
    if (wide > room && room > 0) {
      this.root.style.fontSize = (Math.floor(parseFloat(getComputedStyle(this.root).fontSize) * room / wide * 100) / 100) + 'px';
    }
  };

  // Frame F taken into the model.
  Player.prototype.apply = function (f) {
    var rows = f[3], i;
    if (f.length > 4) { this.resize(f[4], f[5]); }
    for (i = 0; i < rows.length; i += 1) {
      if (rows[i][0] < this.rows) {
        this.model[rows[i][0]] = rows[i][1];
        this.dirty[rows[i][0]] = true;
      }
    }
    this.at = [f[1], f[2]];
  };

  // The rows that changed painted, and the cursor and the bar set.
  Player.prototype.paint = function () {
    var r, runs, line, i, span, style;
    for (r in this.dirty) {
      if (r < this.rows) {
        runs = this.model[r];
        line = this.lines[r];
        line.textContent = '';
        for (i = 0; i < runs.length; i += 2) {
          span = element('span', '', line);
          style = this.styles[runs[i]];
          if (style) { span.style.cssText = style; }
          span.textContent = runs[i + 1];
        }
      }
    }
    this.dirty = {};
    this.cursor.hidden = this.at[0] < 0;
    this.cursor.style.setProperty('--x-cast-col', this.at[0]);
    this.cursor.style.setProperty('--x-cast-row', this.at[1]);
    this.seek.value = this.time;
    this.label.textContent = clock(this.time) + ' / ' + clock(this.duration);
  };

  // The screen as it is at MS: the frames up to it applied, from the
  // start when MS is behind what is shown.
  Player.prototype.show = function (ms) {
    if (ms < this.time) { this.reset(); }
    this.time = ms;
    while (this.next < this.frames.length && this.frames[this.next][0] <= ms) {
      this.apply(this.frames[this.next]);
      this.next += 1;
    }
    this.paint();
  };

  // The same, and the clock set so that playing goes on from MS.
  Player.prototype.jump = function (ms) {
    this.show(ms);
    this.began = performance.now() - ms / this.speed;
  };

  Player.prototype.setSpeed = function (speed) {
    this.speed = speed;
    this.pace.textContent = speed + '\u00d7';
    this.began = performance.now() - this.time / speed;
  };

  Player.prototype.setPlaying = function (on) {
    this.playing = on;
    this.root.classList.toggle('x-cast-playing', on);
    this.button.textContent = on ? '\u275a\u275a' : '\u25b6';
    this.button.setAttribute('aria-label', on ? 'Pause' : 'Play');
  };

  Player.prototype.play = function () {
    var self = this;
    if (this.playing) { return; }
    if (this.time >= this.duration) { this.jump(0); }
    this.began = performance.now() - this.time / this.speed;
    this.setPlaying(true);
    function tick(now) {
      if (!self.playing) { return; }
      var ms = Math.min(self.duration, (now - self.began) * self.speed);
      self.show(Math.max(ms, self.time));
      if (self.time < self.duration) { requestAnimationFrame(tick); return; }
      if (self.loop) { self.jump(0); requestAnimationFrame(tick); return; }
      self.setPlaying(false);
    }
    requestAnimationFrame(tick);
  };

  Player.prototype.pause = function () { this.setPlaying(false); };
  Player.prototype.toggle = function () { if (this.playing) { this.pause(); } else { this.play(); } };

  function start(root) {
    var inline = root.querySelector('script[type="application/json"]');
    var src = root.getAttribute('data-src');
    if (root.xCast) { return; }
    root.xCast = true;
    if (inline) {
      root.xCast = new Player(root, JSON.parse(inline.textContent));
    } else if (src) {
      fetch(src)
        .then(function (r) {
          if (!r.ok) { throw new Error(r.status + ' ' + r.statusText); }
          return r.json();
        })
        .then(function (file) { root.xCast = new Player(root, file); })
        .catch(function (e) { root.textContent = 'x-cast: ' + src + ': ' + e.message; });
    }
  }

  function startAll() {
    Array.prototype.forEach.call(document.querySelectorAll('.x-cast'), start);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startAll);
  } else {
    startAll();
  }
  window.xCast = { start: start, startAll: startAll };
}());
