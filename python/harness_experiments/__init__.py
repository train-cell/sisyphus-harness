"""The experiments of the plan (§11.6, H11), run on the Arena with played models.

An experiment is a folder in `evals/experiments/`: what is asked and how it is judged, the tasks,
and what the played model says. The settings are registered before the first attempt. The Arena runs
and grades the attempts, `harness_eval.stats` gives the verdict, and nothing here judges twice.

A played model says nothing about a real one. So every result is `tested-isolated`, and it shows
that the way of measuring works.
"""
