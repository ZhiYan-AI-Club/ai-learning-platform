    case 'tone': picker();break;
    case 'palette': tone=v;try{localStorage.setItem('book05.tone',v)}catch{}dlg.close();go(light);break;
    case 'listen':listen();break;
    case 'prev':case 'switch':go(()=>{S.featured=(S.featured+(a==='prev'?-1:1)+W.length)%W.length;save();render(false);$(`[data-act=${a}]`)?.focus({preventScroll:true})});break;
