history.pushState(null, "", "PATH");
dispatchEvent(new PopStateEvent("popstate"));
scrollTo(0, 0);
