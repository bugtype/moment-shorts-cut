// Check work and focus, not wall-clock time. Use the demo and the public
// command bridge so the normal history, inspector and track updates all run.
async function exerciseTimeline() {
  const $ = selector => document.querySelector(selector);
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const execute = async (command, args) => {
    const result = await window.moment.execute(command, args);
    check(result.ok, command + ': ' + result.error?.message);
  };
  const captions = $('#captionTrack');
  await execute('captions.replace', {captions: Array.from({length:10000}, (_, index) => ({
    start:index / 1000, end:(index + 1) / 1000, text:'line ' + index,
  }))});
  check(captions.childElementCount === 10000, 'Missing captions in a 10,000-cue timeline');
  const focus = captions.children[5000];
  focus.focus({preventScroll:true});
  let blurs = 0;
  focus.addEventListener('blur', () => blurs++);
  let changed = 0;
  const countNodes = records => {
    for (const record of records) changed += record.addedNodes.length + record.removedNodes.length;
  };
  const observer = new MutationObserver(countNodes);
  observer.observe(captions, {childList:true});
  function checkChanges(expected, action) {
    countNodes(observer.takeRecords());
    check(changed === expected, action + ' changed ' + changed + ' caption nodes, expected ' + expected);
    changed = 0;
  }
  await execute('captions.update', {captionIndex:3, patch:{text:'수정'}});
  checkChanges(0, 'Editing text');
  check(captions.children[3].textContent === '수정', 'Caption text did not change');
  await execute('timeline.replace', {clips:[{start:0.001, end:12}]});
  checkChanges(1, 'Trimming one cue');
  check(captions.childElementCount === 9999 && captions.children[4999] === focus, 'Trim replaced surviving cues');
  await execute('captions.update', {captionIndex:1, patch:{start:10, end:10.1}});
  checkChanges(2, 'Delaying one cue');
  const delayed = () => captions.children[4998] === focus && captions.lastElementChild.dataset.captionKey === '1:0';
  check(delayed(), 'Delayed cue is in the wrong slot');
  $('#undoButton').click();
  check(captions.children[4999] === focus && captions.firstElementChild.dataset.captionKey === '1:0',
    'Undo lost the caption order');
  $('#redoButton').click();
  check(delayed(), 'Redo lost the caption order');
  check(!blurs && document.activeElement === focus, 'A neighboring caption lost focus');
  observer.disconnect();

  await execute('captions.replace', {captions:[]});
  const clips = $('#videoTrack');
  await execute('timeline.replace', {clips:[{start:8,end:12},{start:2,end:5},{start:7,end:8},{start:0,end:1}]});
  for (const [index, remaining] of [[1,3], [2,2]]) {
    clips.children[index].click();
    $('#deleteButton').click();
    check(clips.childElementCount === remaining && clips.children[1].classList.contains('active') &&
      +$('#seek').value === 4, 'Deleting clip ' + index + ' lost the surviving selection or playhead');
  }
  await execute('timeline.replace', {clips:Array.from({length:1000}, (_, i) => ({start:i % 11, end:i % 11 + 1}))});
  const target = clips.children[500];
  target.focus({preventScroll:true});
  const changes = new MutationObserver(() => {});
  changes.observe(clips, {attributes:true, childList:true, subtree:true});
  target.click();
  const first = changes.takeRecords().length;
  target.click();
  const again = changes.takeRecords().length;
  changes.disconnect();
  check(first <= 4 && again === 0, 'Clip selection caused ' + first + ' changes, repeated click caused ' + again);
  check(clips.childElementCount === 1000 && clips.querySelectorAll('.active').length === 1 &&
    clips.querySelectorAll('[aria-pressed="true"]').length === 1 && target.matches('.active[aria-pressed="true"]') &&
    document.activeElement === target && +$('#seek').value === 500, 'Clip activation lost focus, selection or position');
}

async function checkShortCues(page) {
  await page.evaluate(async () => {
    const edit = async (command, args) => {
      const result = await window.moment.execute(command, args);
      if (!result.ok) throw new Error(command + ': ' + result.error?.message);
    };
    await edit('title.update', {patch:{enabled:true, start:0, end:0.08}});
    await edit('credit.update', {patch:{enabled:true, start:11.92, end:12}});
    await edit('captions.replace', {captions:[{start:11.92, end:12, text:'끝'}]});
  });
  for (const [width, height] of [[390,814], [480,270], [1280,850]]) {
    await page.setViewportSize({width, height});
    await page.evaluate(async () => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      if (document.querySelector('#timeline').classList.contains('collapsed'))
        document.querySelector('#timelineToggle').click();
      for (const selector of ['.title-track-block.title', '.title-track-block.credit', '.caption-block']) {
        const button = document.querySelector(selector);
        const track = button.parentElement.getBoundingClientRect(), rect = button.getBoundingClientRect();
        if (Math.abs(rect.width - track.width * 0.08 / 12) > 0.1 || rect.right > track.right + 0.1)
          throw new Error(selector + ' exceeds the duration of an 80 ms cue at width ' + window.innerWidth);
      }
    });
    const seek = page.locator('#seek');
    for (const end of [0.001, 0.08, 11.999, 12]) {
      await page.evaluate(async end => {
        const result = await window.moment.execute('timeline.replace', {clips:[{start:0, end}]});
        if (!result.ok) throw new Error(result.error.message);
        const ruler = document.querySelector('#ruler'), box = ruler.getBoundingClientRect();
        const ticks = [...ruler.children];
        let right = box.left - 1;
        if (ticks.length < 2) throw new Error('Missing time labels at ' + end);
        for (const tick of ticks) {
          const rect = tick.getBoundingClientRect(), at = parseFloat(tick.style.left);
          if (rect.left < right || rect.right > box.right + 0.1)
            throw new Error('Clipped or overlapping time at ' + end);
          if (at > 0 && at < 100 && Math.abs(rect.left + rect.width / 2 - box.left - box.width * at / 100) > 1)
            throw new Error('Misaligned ruler label at ' + at + '%');
          right = rect.right;
        }
      }, end);
      await seek.press('Home');
      await seek.press('ArrowRight');
      const step = Number(await seek.inputValue());
      if (step <= 0 || step >= end || (end >= 1 && step !== 0.01))
        throw new Error('Unusable slider increment at ' + end);
      await seek.press('End');
      if (Number(await seek.inputValue()) !== end) throw new Error('Slider missed the end at ' + end);
      if (end === 0.001) {
        const clock = page.locator('#timeDisplay');
        const label = '00:00.00100';
        if (!(await clock.textContent()).includes(label) || !(await seek.getAttribute('aria-valuetext')).includes(label))
          throw new Error('Missing fractional output time');
        if ((await seek.boundingBox()).width < 32 || await clock.evaluate(t => t.scrollWidth > t.clientWidth + 1))
          throw new Error('Clock or slider clipped at width ' + width);
      }
    }
  }
}

async function checkClipFocus(page) {
  await page.evaluate(() => {
    for (let i = 0; i < 3; i++) document.querySelector('#timelineZoom').click();
  });
  for (const [width, height] of [[1280,850], [844,390], [390,814], [320,568]]) {
    await page.setViewportSize({width, height});
    await page.waitForFunction(() => document.querySelector('#videoTrack').clientWidth > 0);
    await page.evaluate(() => {
      const body = document.querySelector('#timelineBody'), clips = document.querySelector('#videoTrack');
      const label = body.querySelector('.track-labels').getBoundingClientRect();
      clips.children[501].focus({preventScroll:true});
      // The previous clip is inside the scroll container but covered by the sticky column.
      body.scrollLeft += clips.children[500].getBoundingClientRect().right - label.right + 8;
    });
    await page.keyboard.press('Shift+Tab');
    const visible = await page.evaluate(() => {
      const target = document.querySelector('#videoTrack').children[500];
      const clip = target.getBoundingClientRect(), label = document.querySelector('.track-labels').getBoundingClientRect();
      return document.activeElement === target && clip.left >= label.right &&
        target.contains(document.elementFromPoint(clip.x + clip.width / 2, clip.y + clip.height / 2));
    });
    if (!visible) throw new Error('Keyboard focus hidden behind track labels at ' + width + '×' + height);
  }
}

export async function checkTimeline(context, origin) {
  const page = await context.newPage();
  await page.goto(origin);
  await page.evaluate(() => window.moment.ready);
  await checkShortCues(page);
  await page.locator('[data-panel="captions"]').click();
  await page.evaluate(exerciseTimeline);
  await checkClipFocus(page);
  return 'Timeline checks passed for 10,000 captions, undo/redo, clip deletion and keyboard focus across 1,000 clips.';
}
