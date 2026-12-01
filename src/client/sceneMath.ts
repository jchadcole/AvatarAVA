/** Shared by the kiosk and the admin page's scene preview. All boxes are in percent of the scene picture. */
export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Where a picture of aspect `picAr` is drawn inside `box` when it fits inside it
 * standing on the box's bottom edge, centered (object-fit: contain, bottom).
 * `sceneAr` is the scene's width / height, since percents differ on each axis.
 */
export function fittedRect(box: Box, picAr: number, sceneAr: number): Box {
  const boxAr = (box.width * sceneAr) / box.height;
  const width = picAr > boxAr ? box.width : (box.height * picAr) / sceneAr;
  const height = picAr > boxAr ? (box.width * sceneAr) / picAr : box.height;
  return { left: box.left + (box.width - width) / 2, top: box.top + box.height - height, width, height };
}

/** `inner` (percent of `outer`) as percent of the scene. */
export function within(outer: Box, inner: Box): Box {
  return {
    left: outer.left + (inner.left / 100) * outer.width,
    top: outer.top + (inner.top / 100) * outer.height,
    width: (inner.width / 100) * outer.width,
    height: (inner.height / 100) * outer.height,
  };
}
