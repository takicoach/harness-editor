import { Component, createContext, Suspense, type ContextType, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
  pending?: ReactNode;
  onReload?(): void;
}

export const NativeDeferredReload = createContext<{save():Promise<boolean>;reload():void}|null>(null);

/** Keep one unavailable panel from taking down the editing workspace. */
export class NativeDeferredPanel extends Component<Props, { failed: boolean; saving:boolean; saveFailed:boolean }> {
  static contextType = NativeDeferredReload;
  declare context: ContextType<typeof NativeDeferredReload>;
  state = { failed: false, saving:false, saveFailed:false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  private reload = async () => {
    if (this.state.saving) return;
    const flow=this.context, reload=this.props.onReload??flow?.reload;
    if (!reload) return;
    if (!flow) { reload(); return; }
    this.setState({saving:true,saveFailed:false});
    try {
      if (await flow.save()) reload();
      else this.setState({saveFailed:true});
    } catch {
      this.setState({saveFailed:true});
    } finally {
      this.setState({saving:false});
    }
  };

  render() {
    if (this.state.failed) return <div className="native-library-hint" role="alert">
      <p>読み込めませんでした。</p>
      {this.state.saveFailed && <p>保存できなかったため、再読み込みを止めました。</p>}
      <button type="button" className="btn-secondary" disabled={this.state.saving||!this.context&&!this.props.onReload}
        onClick={()=>void this.reload()}>{this.state.saving?'保存中…':'再読み込み'}</button>
    </div>;
    return <Suspense fallback={this.props.pending ?? null}>{this.props.children}</Suspense>;
  }
}
