import { Injectable } from '@angular/core';
import { ActivatedRouteSnapshot, BaseRouteReuseStrategy } from '@angular/router';
@Injectable()
export class AtlasReuse extends BaseRouteReuseStrategy {
  override shouldReuseRoute(
    future: ActivatedRouteSnapshot,
    current: ActivatedRouteSnapshot,
  ): boolean {
    if (
      future.routeConfig?.path === 'kreator/:id' &&
      current.routeConfig === future.routeConfig &&
      future.paramMap.get('id') !== current.paramMap.get('id')
    )
      return false;
    return (
      (future.data['atlas'] === true && current.data['atlas'] === true) ||
      super.shouldReuseRoute(future, current)
    );
  }
}
