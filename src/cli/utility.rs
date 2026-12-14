//! `aoe utility estimate`: record a session's estimate of its task's utility. Contract: docs/guides/task-utility.md.

use anyhow::{bail, Result};
use clap::{Args, Subcommand};

use crate::session::task_utility;

#[derive(Subcommand)]
pub enum UtilityCommands {
    /// Record your best estimate of each term of a task's utility, in the
    /// order the latest refresh request listed them: the market's value at
    /// the term's date if work on the task stops now, and if it is finished.
    /// Run it whenever you think the estimate changed, asked or not.
    Estimate(EstimateArgs),
}

#[derive(Args)]
pub struct EstimateArgs {
    /// The task number.
    pub task: u64,
    /// One value per term if work stops now, comma separated.
    #[arg(long, value_delimiter = ',', required = true)]
    pub stop: Vec<f64>,
    /// One value per term if the task is finished, comma separated.
    #[arg(long, value_delimiter = ',', required = true)]
    pub finish: Vec<f64>,
    /// What could change this forecast. Omit if unknown.
    #[arg(long)]
    pub uncertainty: Option<String>,
    /// Effects counted in other tasks and the evidence for overlap. Omit if unknown.
    #[arg(long)]
    pub shared_effects: Option<String>,
}

pub fn run(command: UtilityCommands) -> Result<()> {
    match command {
        UtilityCommands::Estimate(args) => estimate(args),
    }
}

fn estimate(args: EstimateArgs) -> Result<()> {
    let dir = crate::session::get_app_dir()?;
    let mut store = task_utility::load(&dir)?;
    let session = super::session::current_aoe_session()
        .ok()
        .map(|(_, inst)| inst.id);
    if let Err(e) = task_utility::record_with_notes(
        &mut store,
        args.task,
        args.stop,
        args.finish,
        task_utility::ForecastNotes {
            uncertainty: args.uncertainty,
            shared_effects: args.shared_effects,
        },
        session,
        chrono::Utc::now(),
    ) {
        bail!(e);
    }
    task_utility::save(&dir, &store)?;
    println!("Recorded the utility estimate for task #{}", args.task);
    Ok(())
}
